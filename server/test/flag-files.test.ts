import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import type { Flag, FlagList, Run } from '../src/types.ts'
import { daysAgo, finish, get, git, goodRun, post, removeNewTable, runFlag, settled, smallApp, start, writeApp } from './helpers.ts'

type Entry = { rollout: number | boolean; updatedAt?: string; permanent?: boolean }
const flags = (entries: Record<string, Entry>) => JSON.stringify({ about: 'Settings', features: entries }, null, 2)
const old = daysAgo(200)
const fields = { name: 'key', rollout: 'rollout', changedAt: 'updatedAt', permanent: 'permanent', flags: 'features' }
const config = { flagFile: 'config/production.json', otherFlagFiles: ['config/*.json'], fields }

/** The small app, with its flags in one file for each environment. */
const files = (production: Record<string, Entry>, others: Record<string, Record<string, Entry>>) => ({
  ...smallApp,
  'flags.json': '{}',
  'config/production.json': flags(production),
  ...Object.fromEntries(Object.entries(others).map(([name, entries]) => [`config/${name}.json`, flags(entries)])),
})
const flag = async (app: ReturnType<typeof start>['app'], name: string) => {
  const list = await get<FlagList>(app, '/api/flags')
  const found = list.flags.find((f) => f.name === name) as Flag
  return [found.group, found.age.days, found.reason]
}

describe('an app with several flag files', () => {
  test('keeps a flag that another file sets differently', async () => {
    const { app } = start({
      config,
      files: files(
        {
          'new-table': { rollout: 100, updatedAt: old }, 'old-banner': { rollout: 0, updatedAt: old }, 'half-on': { rollout: 100, updatedAt: old },
          fresh: { rollout: 100, updatedAt: old }, panic: { rollout: 100, updatedAt: old }, unused: { rollout: 0, updatedAt: old },
        },
        {
          development: {
            'new-table': { rollout: 100, updatedAt: old }, 'old-banner': { rollout: true, updatedAt: old }, 'half-on': { rollout: 50, updatedAt: old },
            fresh: { rollout: 100, updatedAt: daysAgo(10) }, panic: { rollout: 100, updatedAt: old, permanent: true }, unused: { rollout: 100, updatedAt: old },
            'not-listed': { rollout: 100, updatedAt: old },
          },
          test: { 'old-banner': { rollout: 100, updatedAt: old } },
        },
      ),
    })
    expect(await flag(app, 'new-table')).toEqual(['run', 200, 'On for everyone for 200 days.'])
    expect(await flag(app, 'old-banner')).toEqual(['stay', 200, 'Off for everyone, but on for everyone in config/development.json and 1 more file.'])
    expect(await flag(app, 'half-on')).toEqual(['stay', 200, 'On for everyone, but on for 50% of users in config/development.json.'])
    expect(await flag(app, 'fresh')).toEqual(['stay', 10, 'On for everyone for 10 days, which is under the 90 days needed.'])
    expect(await flag(app, 'panic')).toEqual(['stay', 200, 'This is a kill switch, so it stays.'])
    expect(await flag(app, 'not-listed')).toEqual(['stay', null, 'It isn’t in config/production.json, but config/development.json has it.'])
    expect(await flag(app, 'unused')).toEqual(['unused', 200, 'The code never mentions it, and it hasn’t changed for 200 days.'])
    expect(await get(app, '/api/flags')).toMatchObject({ otherFlagFiles: ['config/development.json', 'config/test.json'], unlistedFlagFiles: [] })
  })

  test('removes a flag from every file, and only the server edits them', async () => {
    const entry = { rollout: 100, updatedAt: old }
    const { app } = start({
      config,
      files: files({ 'new-table': entry, other: entry }, { development: { 'new-table': entry }, test: { other: entry } }),
      script: [
        { call: 'read_file', input: { path: 'config/development.json' } },
        { call: 'search_code', input: { text: 'new-table' } },
        { call: 'propose_change', input: { edits: [{ path: 'config/development.json', find: '"features"', replace: '"nothing"' }] } },
        ...goodRun,
      ],
    })
    const { run, events } = await runFlag(app, 'new-table')
    const said = events.filter((e) => e.kind === 'tool' || e.kind === 'refusal').map((e) => JSON.stringify(e.output ?? e.error))
    expect(said[0]).toContain('Use list_flags')
    expect(said[1]).toContain('src/App.jsx')
    expect(said[1]).not.toContain('config/')
    expect(said[2]).toContain('The server edits the flag file')
    expect(run.state).toBe('review')
    expect(run.diff).toContain('--- a/config/production.json')
    expect(run.diff).toContain('--- a/config/development.json')
    expect(run.diff).not.toContain('config/test.json')
  })

  test('tells the agent what the other files say, and refuses to remove the flag', async () => {
    const { app } = start({
      config,
      files: files({ 'new-table': { rollout: 100, updatedAt: old } }, { development: { 'new-table': { rollout: 0, updatedAt: old } } }),
      script: [{ call: 'list_flags', input: { name: 'new-table' } }, { call: 'propose_change', input: removeNewTable }, finish('leave')],
    })
    const { run, events } = await runFlag(app, 'new-table')
    expect(JSON.stringify(events)).toContain('new-table: on for everyone, last changed 200 days ago, but off for everyone in config/development.json')
    expect(events.find((e) => e.kind === 'refusal')!.output).toMatchObject({ rule: 'other-file', message: expect.stringContaining('Finish with leave') })
    expect(run).toMatchObject({ state: 'left', diff: null })
  })

  test('starts over in every file when the agent kept the wrong code', async () => {
    const entry = { rollout: 100, updatedAt: old }
    const { app } = start({
      config,
      files: files({ 'new-table': entry }, { development: { 'new-table': entry } }),
      script: [{ call: 'propose_change', input: removeNewTable }, { call: 'run_typecheck' }, finish('keep_off'), ...goodRun],
    })
    const { run } = await runFlag(app, 'new-table')
    expect(run.state).toBe('review')
    expect(run.diff!.match(/^-.*"new-table"/gm)).toHaveLength(2)
  })

  test('removes unused entries from every file', async () => {
    const entry = { rollout: 0, updatedAt: old }
    const code = { 'src/Rest.jsx': "import { useFlag } from './useFlag.js'\nexport const rest = () => useFlag('kept')\n", 'src/App.jsx': 'export const App = () => null\n' }
    const { app } = start({ config, files: { ...files({ gone: entry, kept: entry }, { development: { gone: { ...entry, rollout: 100 }, kept: entry } }), ...code } })
    const response = await post(app, '/api/runs/unused')
    expect(response.statusCode, response.body).toBeLessThan(300)
    const { run } = await settled(app, response.json<Run>().id)
    expect(run.diff!.match(/^-.*"gone"/gm)).toHaveLength(2)
    expect(run.diff).not.toMatch(/^-.*"kept"/m)
  })
})

describe('approving a removal from several flag files', () => {
  const entry = { rollout: 100, updatedAt: old }
  const waiting = async () => {
    const target = writeApp(files({ 'new-table': entry, other: entry }, { development: { 'new-table': entry, other: entry } }), { git: true })
    const { app } = start({ target, config, script: goodRun })
    const { run } = await runFlag(app, 'new-table')
    expect(run.state).toBe('review')
    return { target, approve: async () => (await post(app, `/api/runs/${run.id}/approve`)).json<Run>() }
  }
  const commit = (target: string, path: string, text: string) => {
    writeFileSync(join(target, path), text)
    git(target, 'add', '-A')
    git(target, 'commit', '-q', '-m', 'change')
  }

  test('commits all of them', async () => {
    const { target, approve } = await waiting()
    const { state, branch } = await approve()
    expect(state).toBe('approved')
    const show = (path: string) => execFileSync('git', ['show', `${branch}:${path}`], { cwd: target, encoding: 'utf8' })
    for (const path of ['config/production.json', 'config/development.json']) expect(Object.keys(JSON.parse(show(path)).features)).toEqual(['other'])
    expect(readFileSync(join(target, 'config/development.json'), 'utf8')).toContain('new-table')
  })

  test('goes back to a person when another file changed the flag since', async () => {
    const { target, approve } = await waiting()
    commit(target, 'config/staging.json', flags({ 'new-table': { rollout: 0, updatedAt: old } }))
    expect(await approve()).toMatchObject({ state: 'handed', reason: expect.stringContaining('The flag changed on “main” since this run') })
  })

  test('goes back to a person when a new file lists the flag too', async () => {
    const { target, approve } = await waiting()
    commit(target, 'config/staging.json', flags({ 'new-table': entry }))
    expect(await approve()).toMatchObject({ state: 'handed', reason: expect.stringContaining('config/staging.json on “main” lists this flag too') })
  })
})

describe('the age of a flag in several flag files', () => {
  const on = (date: string, target: string, path: string, entries: Record<string, boolean> | null) => {
    if (entries) writeFileSync(join(target, path), JSON.stringify({ features: entries }))
    execFileSync('git', ['add', '-A'], { cwd: target })
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'flags'], {
      cwd: target, env: { ...process.env, GIT_AUTHOR_DATE: `${date}T12:00:00Z`, GIT_COMMITTER_DATE: `${date}T12:00:00Z` },
    })
  }

  test('counts from the last change in any of them, and a new file with the same value is no change', async () => {
    const target = writeApp({ 'src/a.js': "useFlag('one'); useFlag('two')", 'config/production.json': '{"features":{}}' })
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: target })
    on(daysAgo(300), target, 'config/production.json', { one: true, two: true })
    on(daysAgo(250), target, 'config/development.json', { one: false, two: true })
    on(daysAgo(20), target, 'config/development.json', { one: true, two: true })
    on(daysAgo(10), target, 'config/staging.json', { one: true, two: true })
    const { app } = start({ target, config })
    expect(await flag(app, 'one')).toEqual(['stay', 20, 'On for everyone for 20 days, which is under the 90 days needed.'])
    expect(await flag(app, 'two')).toEqual(['run', 300, 'On for everyone for at least 300 days.'])
  })
})

describe('setting up several flag files', () => {
  const entry = { rollout: 100, updatedAt: old }
  const app = files({ 'new-table': entry }, { development: { 'new-table': entry } })
  const error = async (over: object, more: Record<string, string> = {}) => {
    const response = await start({ files: { ...app, ...more }, config: { ...config, ...over } }).app.inject('/api/flags')
    expect(response.statusCode).toBe(400)
    return response.json<{ error: string }>().error
  }

  test('a file without flags that fits the pattern is left out', async () => {
    const { app: server } = start({ files: { ...app, 'config/client.json': '["a", "b"]', 'config/more/deep.json': '{' }, config })
    expect(await get(server, '/api/flags')).toMatchObject({ otherFlagFiles: ['config/development.json'] })
  })

  test('a mistake in the setting or in a file says where it is', async () => {
    expect(await error({ otherFlagFiles: ['settings/*.json'] })).toContain('"settings/*.json"')
    expect(await error({ otherFlagFiles: ['config/nope.json'] })).toContain('"config/nope.json"')
    expect(await error({ otherFlagFiles: ['config/client.json'] }, { 'config/client.json': '["a"]' })).toContain('config/client.json')
    expect(await error({}, { 'config/broken.json': '{' })).toContain('config/broken.json')
  })

  test('files next to the flag file that list the same flags are pointed out until the setting is there', async () => {
    const list = (over: object) => get<FlagList>(start({ files: { ...app, 'config/broken.json': '{', 'config/other.json': '{"features":{"x":true}}' }, config: { ...config, ...over } }).app, '/api/flags')
    expect(await list({ otherFlagFiles: undefined })).toMatchObject({ otherFlagFiles: [], unlistedFlagFiles: ['config/development.json'] })
    expect(await list({ otherFlagFiles: [] })).toMatchObject({ otherFlagFiles: [], unlistedFlagFiles: [] })
  })
})
