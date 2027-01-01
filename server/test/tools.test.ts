import { describe, expect, test } from 'vitest'
import type { ScriptStep } from '../src/models/scripted.ts'
import type { RunEvent } from '../src/types.ts'
import { finish, goodRun, removeNewTable, runFlag, smallApp, start } from './helpers.ts'

const output = (events: RunEvent[], name: string) =>
  String(events.findLast((e) => (e.kind === 'tool' || e.kind === 'refusal') && e.name === name)?.output)

describe('the tools', () => {
  const one = async (step: ScriptStep, files: Record<string, string> = smallApp, git = false) => {
    const { app } = start({ files, git, script: [step, finish('hand_over')] })
    return (await runFlag(app, 'new-table')).events
  }

  test('show facts about flags but not what to do with them', async () => {
    const all = output(await one({ call: 'list_flags' }), 'list_flags')
    expect(all).toContain('panic: on for everyone, last changed 400 days ago, marked permanent (a kill switch)')
    expect(all).toContain('old-banner: off for everyone, ')
    expect(all).toContain('half-on: on for 30% of users, ')
    expect(all.split('\n')).toHaveLength(7)
    const typo = output(await one({ call: 'list_flags', input: { name: 'new-tabel' } }), 'list_flags')
    expect(typo).toContain('"new-tabel" isn\'t in the flag file.')
    expect(typo).toContain('Similar names in the flag file:\nnew-table')
  })

  test('cannot see secrets, packages or anything outside the app', async () => {
    const files = {
      ...smallApp, '.env': 'TOP_SECRET=1', 'src/deploy.pem': 'TOP_SECRET', '.npmrc': '//registry/:_authToken=TOP_SECRET', 'node_modules/x/index.js': 'TOP_SECRET',
      'src/credentials.json': 'TOP_SECRET', 'config/secrets.yml': 'TOP_SECRET', 'dist/app.js': 'TOP_SECRET',
    }
    expect(output(await one({ call: 'search_code', input: { text: 'TOP_SECRET' } }, files, true), 'search_code')).toBe('No file contains "TOP_SECRET".')
    for (const path of ['.env', '.npmrc', '../../../../etc/passwd', '/etc/passwd', 'node_modules/x/index.js']) {
      expect(output(await one({ call: 'read_file', input: { path } }, files), 'read_file')).toContain('There is no file')
    }
  })

  test('see source folders that are named like build output', async () => {
    const files = { ...smallApp, 'src/build/steps.js': 'export const FIND_ME = 1', 'src/coverage/map.js': 'export const FIND_ME = 2' }
    const found = output(await one({ call: 'search_code', input: { text: 'FIND_ME' } }, files), 'search_code')
    expect(found).toContain('src/build/steps.js')
    expect(found).toContain('src/coverage/map.js')
  })

  test('change nothing when one edit of several is wrong', async () => {
    const [first] = removeNewTable.edits
    const events = await one({ call: 'propose_change', input: { edits: [first, { path: 'src/App.jsx', find: 'rows', replace: '' }] } })
    expect(output(events, 'propose_change')).toContain('more than once, so nothing was changed')
  })

  test('delete a file once when it is named twice', async () => {
    const twice = { ...removeNewTable, delete: ['src/OldTable.jsx', './src/OldTable.jsx'] }
    expect(output(await one({ call: 'propose_change', input: twice }), 'propose_change')).toContain('Done. The difference so far:')
  })

  test('show only the errors that the edits caused', async () => {
    const { app } = start({ script: [{ call: 'propose_change', input: { edits: [removeNewTable.edits[1]] } }, { call: 'run_typecheck' }, finish('hand_over')] })
    const checked = output((await runFlag(app, 'new-table')).events, 'run_typecheck')
    expect(checked).toContain('Your edits caused 1 new error')
    expect(checked).toContain("Cannot find name 'OldTable'")
    expect(checked).not.toContain('brokenBefore')
  })

  test('know an old error again when its text lists what is in the flag file', async () => {
    const files = {
      ...smallApp,
      'flags.json': JSON.stringify({ 'new-table': { rollout: 100, updatedAt: '2025-01-01' }, other: { rollout: 100, updatedAt: '2025-01-01' } }),
      'src/useFlag.js': "import file from '../flags.json'\nexport const useFlag = (name) => file[name]?.rollout === 100\nexport const extra = file.notThere\n",
    }
    const { events, run } = await runFlag(start({ files, script: goodRun }).app, 'new-table')
    expect(output(events, 'run_typecheck')).toBe('No new errors.')
    expect(run).toMatchObject({ state: 'review' })
  })

  test('search the source first', async () => {
    const files = { ...smallApp, '.tools/bundle.js': 'const FIND_ME = 1', 'src/z.js': 'export const FIND_ME = 2' }
    const found = output(await one({ call: 'search_code', input: { text: 'FIND_ME' } }, files), 'search_code')
    expect(found.split('\n').map((line) => line.split(':')[0])).toEqual(['src/z.js', '.tools/bundle.js'])
  })

  test('answer a wrong tool name or input with an error the model can fix', async () => {
    expect(output(await one({ call: 'merge_pull_request' }), 'merge_pull_request')).toContain('There is no tool called merge_pull_request')
    expect(output(await one({ call: 'read_file', input: '{"path": ' }), 'read_file')).toContain("The input isn't right")
  })
})
