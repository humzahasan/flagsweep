import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { scriptedModel } from '../src/models/scripted.ts'
import type { FlagsView, LiveMessage, RunEvent } from '../src/types.ts'
import { get, goodRun, post, removeNewTable, runFlag, smallApp, start } from './helpers.ts'

const tools = (events: RunEvent[]) => events.filter((e) => e.kind === 'tool' || e.kind === 'refusal')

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
    expect(run.diff).not.toMatch(/^[-+].*old-banner/m)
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

  test('a JavaScript diff keeps its lighter-check mark in an app that is mostly TypeScript', async () => {
    const files = { ...smallApp, 'src/a.ts': 'export const a = 1', 'src/b.ts': 'export const b = 1', 'src/c.ts': 'export const c = 1', 'src/d.ts': 'export const d = 1', 'src/e.ts': 'export const e = 1', 'src/f.ts': 'export const f = 1' }
    const { app } = start({ files })
    expect((await get<FlagsView>(app, '/api/flags')).language).toBe('typescript')
    expect((await runFlag(app, 'new-table')).run).toMatchObject({ state: 'review', check: { language: 'javascript' } })
  })

  test('works on a TypeScript app, in a subfolder of a git repo', async () => {
    const files = Object.fromEntries(
      Object.entries(smallApp).map(([path, text]) => [`web/${path.replace('.jsx', '.tsx').replace('.js"', '.ts"').replace(/\.js$/, '.ts')}`, text.replaceAll('.jsx', '.tsx').replaceAll("'./useFlag.js'", "'./useFlag.ts'").replace('({ rows })', '({ rows }: { rows: string[] })')]),
    )
    files['web/tsconfig.json'] = '{ "extends": "../tsconfig.base.json" }'
    files['tsconfig.base.json'] = '{ "compilerOptions": { "strict": true, "jsx": "preserve", "module": "esnext", "moduleResolution": "bundler", "resolveJsonModule": true, "allowImportingTsExtensions": true, "noEmit": true } }'
    const edits = JSON.parse(JSON.stringify(removeNewTable).replaceAll('.jsx', '.tsx').replaceAll('useFlag.js', 'useFlag.ts').replace('({ rows })', '({ rows }: { rows: string[] })'))
    const script = goodRun.map((s) =>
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
