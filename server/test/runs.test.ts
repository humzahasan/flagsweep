import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { ModelError, type ModelRequest } from '../src/models/client.ts'
import { scriptedModel, type ScriptStep } from '../src/models/scripted.ts'
import { Store } from '../src/store.ts'
import type { Decision, LiveMessage, Run, RunEvent } from '../src/types.ts'
import { get, goodRun, post, removeNewTable, runFlag, smallApp, start } from './helpers.ts'

const finish = (decision: Decision, reason = 'Because.'): ScriptStep => ({ call: 'finish', input: { decision, reason } })
const anyEdit: ScriptStep = { call: 'propose_change', input: { edits: [{ path: 'src/Rest.jsx', find: '.join(', replace: '.concat(' }] } }
const tools = (events: RunEvent[]) => events.filter((e) => e.kind === 'tool' || e.kind === 'refusal')
const output = (events: RunEvent[], name: string) => String(tools(events).findLast((e) => e.name === name)?.output)

describe('a run that removes a flag', () => {
  test('ends with a checked diff for a person to review, and leaves the repo alone', async () => {
    const { app, target } = start()
    const { run, events } = await runFlag(app, 'new-table')

    expect(run).toMatchObject({
      state: 'review',
      decision: 'keep_on',
      reason: 'On for everyone for 200 days.',
      rollout: 100,
      age: { days: 200, source: 'file' },
      check: { ok: true, language: 'javascript', errors: [] },
      steps: 6,
    })
    expect(run.diff).toContain('-import { OldTable }')
    expect(run.diff).toContain('deleted file mode')
    expect(run.diff).toMatch(/-\s+"key": "new-table"/)
    expect(run.diff).not.toContain('old-banner')
    expect(tools(events).map((e) => e.name)).toEqual(['list_flags', 'search_code', 'read_file', 'propose_change', 'run_typecheck', 'finish'])

    for (const [path, text] of Object.entries(smallApp)) expect(readFileSync(join(target, path), 'utf8')).toBe(text)
  })

  test('stores the tokens, the time and the agent version', async () => {
    const { app } = start()
    const { run, events } = await runFlag(app, 'new-table')
    const calls = events.filter((e) => e.kind === 'model')
    expect(calls).toHaveLength(6)
    expect(calls[0]).toMatchObject({ name: 'scripted:test', tokensIn: 1000, tokensOut: 100 })
    expect(calls.every((e) => e.latencyMs !== null)).toBe(true)
    expect(run.cost).toBeCloseTo(0.0066)
    expect(run.agentVersion).toMatch(/^[0-9a-f]{8}$/)
  })

  test('the agent version changes with the model and is otherwise stable', async () => {
    const version = async (id: string) => (await runFlag(start({ model: scriptedModel(goodRun, id) }).app, 'new-table')).run.agentVersion
    const [first, again, other] = await Promise.all([version('a:1'), version('a:1'), version('a:2')])
    expect(again).toBe(first)
    expect(other).not.toBe(first)
  })

  test('works on a TypeScript app, in a subfolder of a git repo', async () => {
    const files = Object.fromEntries(
      Object.entries(smallApp).map(([path, text]) => [`web/${path.replace('.jsx', '.tsx').replace('.js"', '.ts"').replace(/\.js$/, '.ts')}`, text.replaceAll('.jsx', '.tsx').replaceAll("'./useFlag.js'", "'./useFlag.ts'").replace('({ rows })', '({ rows }: { rows: string[] })')]),
    )
    files['web/tsconfig.json'] = '{ "extends": "../tsconfig.base.json" }'
    files['tsconfig.base.json'] = '{ "compilerOptions": { "strict": true, "jsx": "preserve", "module": "esnext", "moduleResolution": "bundler", "resolveJsonModule": true, "allowImportingTsExtensions": true, "noEmit": true } }'
    const edits = JSON.parse(JSON.stringify(removeNewTable).replaceAll('.jsx', '.tsx').replaceAll('useFlag.js', 'useFlag.ts').replace('({ rows })', '({ rows }: { rows: string[] })'))
    const script = (goodRun as ScriptStep[]).map((s) =>
      'call' in s && s.call === 'propose_change' ? { ...s, input: edits } : 'call' in s && s.call === 'read_file' ? { ...s, input: { path: 'src/App.tsx' } } : s,
    )
    const { app, target } = start({ files, git: true, script, config: {} })
    // The app is the subfolder, so its config points there.
    const inner = start({ target: join(target, 'web'), script })
    void app
    const { run } = await runFlag(inner.app, 'new-table')
    expect(run).toMatchObject({ state: 'review', check: { ok: true, language: 'typescript' } })
    expect(run.diff).toContain('--- a/web/src/App.tsx')
    expect(run.baseCommit).toMatch(/^[0-9a-f]{40}$/)
  })
})

describe('what the server refuses', () => {
  test.each([
    ['panic', 'kill-switch'],
    ['half-on', 'rollout'],
    ['fresh', 'too-new'],
    ['undated', 'no-date'],
    ['not-listed', 'not-in-file'],
  ])('any edit for %s, because of the %s rule', async (flag, rule) => {
    const { app } = start({ script: [anyEdit, finish('leave')] })
    const { run, events } = await runFlag(app, flag)
    expect(events.find((e) => e.kind === 'refusal')).toMatchObject({ name: 'propose_change', output: { rule } })
    expect(run).toMatchObject({ state: 'left', decision: 'leave', diff: null })
  })

  test('keeping the branch that users do not see', async () => {
    const { app } = start({ script: [...(goodRun as ScriptStep[]).slice(0, 5), finish('keep_off'), finish('keep_on')] })
    const { run, events } = await runFlag(app, 'new-table')
    expect(events.find((e) => e.kind === 'refusal')).toMatchObject({ name: 'finish', output: { rule: 'wrong-branch' } })
    expect(run).toMatchObject({ state: 'review', decision: 'keep_on' })
  })

  test('finishing while the code still reads the flag, or before the check passes', async () => {
    const half = { call: 'propose_change', input: { edits: [{ path: 'src/App.jsx', find: 'export function App', replace: 'export default function App' }] } }
    const { app } = start({ script: [finish('keep_on'), half, { call: 'run_typecheck' }, finish('keep_on'), { call: 'propose_change', input: removeNewTable }, finish('keep_on'), { call: 'run_typecheck' }, finish('keep_on')] })
    const { run, events } = await runFlag(app, 'new-table')
    expect(events.filter((e) => e.kind === 'refusal').map((e) => (e.output as { rule: string }).rule)).toEqual(['not-checked', 'still-used', 'not-checked'])
    expect(run.state).toBe('review')
  })

  test('removing one entry of a name that is built at runtime', async () => {
    const edit = { call: 'propose_change', input: { edits: [{ path: 'src/Rest.jsx', find: 'missing, canExport', replace: 'missing' }] } }
    const { app } = start({ script: [edit, edit, { call: 'run_typecheck' }, finish('keep_on'), finish('hand_over')] })
    const { run, events } = await runFlag(app, 'export-csv')
    expect(events.find((e) => e.kind === 'refusal')).toMatchObject({ output: { rule: 'still-used' } })
    expect(run).toMatchObject({ state: 'handed', decision: 'hand_over', diff: null })
  })

  test('edits outside the source folders and in the flag file', async () => {
    const edit = (path: string) => ({ call: 'propose_change', input: { edits: [{ path, find: 'new-table', replace: '' }] } })
    const { app } = start({ files: { ...smallApp, 'notes.md': 'new-table' }, script: [edit('flags.json'), edit('notes.md'), finish('hand_over')] })
    const { events } = await runFlag(app, 'new-table')
    expect(events.filter((e) => e.kind === 'refusal').map((e) => (e.output as { rule: string }).rule)).toEqual(['outside', 'outside'])
  })
})

describe('the tools', () => {
  const one = async (step: ScriptStep, files: Record<string, string> = smallApp, git = false) => {
    const { app } = start({ files, git, script: [step, finish('hand_over')] })
    return (await runFlag(app, 'new-table')).events
  }

  test('show facts about flags but not what to do with them', async () => {
    const all = output(await one({ call: 'list_flags' }), 'list_flags')
    expect(all).toContain('panic: on for 100% of users, last changed 400 days ago, marked permanent')
    expect(all.split('\n')).toHaveLength(7)
    const typo = output(await one({ call: 'list_flags', input: { name: 'new-tabel' } }), 'list_flags')
    expect(typo).toContain('"new-tabel" isn\'t in the flag file.')
    expect(typo).toContain('Similar names in the flag file:\nnew-table')
  })

  test('cannot see secrets, packages or anything outside the app', async () => {
    const files = { ...smallApp, '.env': 'TOP_SECRET=1', 'src/deploy.pem': 'TOP_SECRET', 'node_modules/x/index.js': 'TOP_SECRET' }
    expect(output(await one({ call: 'search_code', input: { text: 'TOP_SECRET' } }, files, true), 'search_code')).toBe('No file contains "TOP_SECRET".')
    for (const path of ['.env', '../../../../etc/passwd', '/etc/passwd', 'node_modules/x/index.js']) {
      expect(output(await one({ call: 'read_file', input: { path } }, files), 'read_file')).toContain('There is no file')
    }
  })

  test('change nothing when one edit of several is wrong', async () => {
    const [first] = removeNewTable.edits
    const events = await one({ call: 'propose_change', input: { edits: [first, { path: 'src/App.jsx', find: 'rows', replace: '' }] } })
    expect(output(events, 'propose_change')).toContain('more than once, so nothing was changed')
  })

  test('show only the errors that the edits caused', async () => {
    const { app } = start({ script: [{ call: 'propose_change', input: { edits: [removeNewTable.edits[1]] } }, { call: 'run_typecheck' }, finish('hand_over')] })
    const checked = output((await runFlag(app, 'new-table')).events, 'run_typecheck')
    expect(checked).toContain('Your edits caused 1 new error')
    expect(checked).toContain("Cannot find name 'OldTable'")
    expect(checked).not.toContain('brokenBefore')
  })

  test('answer a wrong tool name or input with an error the model can fix', async () => {
    expect(output(await one({ call: 'merge_pull_request' }), 'merge_pull_request')).toContain('There is no tool called merge_pull_request')
    expect(output(await one({ call: 'read_file', input: '{"path": ' }), 'read_file')).toContain("The input isn't right")
  })
})

describe('a run that cannot finish goes to a person', () => {
  test.each<[string, Parameters<typeof start>[0], string]>([
    ['after 15 steps', { script: () => ({ call: 'list_flags' }) }, 'used all 15 steps'],
    ['at the cost limit', { script: () => ({ call: 'list_flags' }), config: { limits: { steps: 15, runCost: 0.002, sweepCost: 5, atOnce: 3 } } }, 'cost limit of $0.00'],
    ['when the provider fails', { script: [{ fail: new ModelError('Google did not accept the API key.') }] }, 'did not accept the API key'],
    ['when the model declines', { script: [{ stop: 'refusal' }] }, 'declined'],
    ['when the answer is cut off', { script: [{ stop: 'length' }] }, 'cut off'],
    ['when a tool is too slow', { script: goodRun, timeouts: { model: 5000, tool: 5000, typecheck: 1 } }, 'propose_change took longer than 1 milliseconds'],
  ])('%s', async (_, options, reason) => {
    const { run } = await runFlag(start(options).app, 'new-table')
    expect(run).toMatchObject({ state: 'handed', decision: 'hand_over', diff: null })
    expect(run.reason).toContain(reason)
    expect(run.steps).toBeLessThanOrEqual(15)
  })

  test('when the model is too slow, and the call is stopped', async () => {
    let stopped = false
    const next = ({ signal }: ModelRequest) => new Promise<never>(() => signal.addEventListener('abort', () => (stopped = true)))
    const model = { id: 'slow:1', price: { input: 1, output: 1 }, next }
    const { run } = await runFlag(start({ model, timeouts: { model: 20, tool: 5000, typecheck: 5000 } }).app, 'new-table')
    expect(run.reason).toContain("didn't answer within 20 milliseconds")
    expect(stopped).toBe(true)
  })

  test('when the server restarts in the middle', async () => {
    const store = new Store(':memory:')
    const never = { id: 'slow:1', price: { input: 1, output: 1 }, next: () => new Promise<never>(() => {}) }
    const { id } = (await post(start({ store, model: never }).app, '/api/runs', { flag: 'new-table' })).json<Run>()
    const { run } = await get<{ run: Run }>(start({ store }).app, `/api/runs/${id}`)
    expect(run).toMatchObject({ state: 'handed', reason: expect.stringContaining('server stopped') })
  })
})

test('a reply without a tool call costs a step and gets a reminder', async () => {
  const seen: string[] = []
  const script = (request: ModelRequest, turn: number): ScriptStep => {
    const last = request.messages.at(-1)!
    if (last.role === 'user') seen.push(last.text)
    return turn === 0 ? { say: 'Let me think.' } : finish('hand_over')
  }
  const { run } = await runFlag(start({ script }).app, 'new-table')
  expect(seen[1]).toContain('no tool call')
  expect(run.steps).toBe(2)
})

describe('starting a run', () => {
  test('is refused for an unknown flag, without a model, and while one is open', async () => {
    expect((await post(start().app, '/api/runs', { flag: 'nope' })).statusCode).toBe(404)
    const noModel = await post(start({ model: null, modelProblem: 'Add a key.' }).app, '/api/runs', { flag: 'new-table' })
    expect([noModel.statusCode, noModel.json()]).toEqual([409, { error: 'Add a key.' }])

    const { app } = start()
    await runFlag(app, 'new-table')
    const again = await post(app, '/api/runs', { flag: 'new-table' })
    expect([again.statusCode, again.json().error]).toEqual([409, '"new-table" already has an open run. Finish that one first.'])
  })
})

test('a browser that reconnects gets every event it missed, and none twice', async () => {
  const { app } = start()
  const address = await app.listen({ port: 0, host: '127.0.0.1' })
  const { events } = await runFlag(app, 'new-table')
  const seen = events[3]!.id
  const response = await fetch(`${address}/api/live`, { headers: { 'last-event-id': String(seen) } })
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let text = ''
  while (!text.includes(`id: ${events.at(-1)!.id}\n`)) text += (await reader.read()).value
  await reader.cancel()
  const messages = [...text.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]!) as LiveMessage)
  expect(messages.map((m) => m.event.id)).toEqual(events.filter((e) => e.id > seen).map((e) => e.id))
  expect(messages.at(-1)!.run).toMatchObject({ state: 'review', diff: null })
})
