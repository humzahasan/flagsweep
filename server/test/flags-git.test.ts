import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'
import { createApp } from '../src/app.ts'
import { loadConfig, type Config } from '../src/config.ts'
import { Store } from '../src/store.ts'
import type { FlagList } from '../src/types.ts'

const now = new Date('2026-12-31T12:00:00Z')
const folders: string[] = []
afterEach(() => folders.splice(0).forEach((f) => rmSync(f, { recursive: true, force: true })))

function folder() {
  const path = mkdtempSync(join(tmpdir(), 'flags-git-'))
  folders.push(path)
  return path
}

const git = (cwd: string, args: string[], date = '2026-01-01T12:00:00Z') =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    stdio: 'pipe',
  })

/** A repo whose app is in "app/", with one commit for each version of the flag file. */
function repo(versions: [date: string, text: string | null][], flagFile = 'flags.json') {
  const root = folder()
  const app = join(root, 'app')
  mkdirSync(join(app, 'src'), { recursive: true })
  writeFileSync(join(app, 'src/app.js'), '')
  git(root, ['init', '-q', '-b', 'main'])
  for (const [date, text] of versions) {
    if (text === null) rmSync(join(app, flagFile))
    else writeFileSync(join(app, flagFile), text)
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '--allow-empty', '-m', 'flags'], `${date}T12:00:00Z`)
  }
  return { root, app }
}

async function ages(target: string, over: Partial<Config> = {}) {
  const base = loadConfig(fileURLToPath(new URL('../../flagsweep.config.json', import.meta.url)), {})
  const store = new Store(':memory:')
  const response = await createApp({ config: { ...base, target, ...over }, store, model: null, now: () => now }).inject('/api/flags')
  store.close()
  expect(response.statusCode, response.body).toBe(200)
  return Object.fromEntries(response.json<FlagList>().flags.map((f) => [f.name, f.age]))
}

test('ages come from a settings file that holds plain values, too', async () => {
  const settings = (features: object, more = {}) => JSON.stringify({ env: 'production', ...more, features }, null, 2)
  const { app } = repo([
    ['2026-01-01', settings({ same: true, changed: false })],
    ['2026-09-22', settings({ same: true, changed: true })],
    // Another setting changes here, so no age moves.
    ['2026-12-01', settings({ same: true, changed: true }, { url: '/in' })],
  ])
  expect(await ages(app, { fields: { name: 'key', rollout: 'rollout', flags: 'features' } })).toEqual({
    same: { days: 364, source: 'at-least' },
    changed: { days: 100, source: 'git' },
  })
})

const file = (...flags: object[]) => JSON.stringify({ flags }, null, 2)

test('the last commit that changed the rollout, or added the entry, gives the age', async () => {
  const flag = (key: string, rollout: number, more = {}) => ({ key, rollout, createdAt: '2025-01-01', ...more })
  const { app } = repo([
    ['2026-01-01', file(flag('changed', 0), flag('same', 100), flag('flapped', 100), { key: 'no-added-date', rollout: 100 })],
    ['2026-03-01', file(flag('changed', 50), flag('same', 100), flag('flapped', 0), { key: 'no-added-date', rollout: 100 })],
    ['2026-09-22', file(flag('changed', 100), flag('same', 100), flag('flapped', 100), { key: 'no-added-date', rollout: 100 }, flag('added', 100))],
    // Only a description changes here, so no age moves.
    ['2026-12-01', file(flag('changed', 100, { description: 'x' }), flag('same', 100), flag('flapped', 100), { key: 'no-added-date', rollout: 100 }, flag('added', 100), flag('dated', 100, { updatedAt: '2026-12-21' }))],
  ])
  expect(await ages(app)).toEqual({
    changed: { days: 100, source: 'git' },
    flapped: { days: 100, source: 'git' },
    added: { days: 100, source: 'git' },
    // The same in every version, so it has been like this for at least as long as the oldest one.
    same: { days: 364, source: 'at-least' },
    'no-added-date': { days: 364, source: 'at-least' },
    dated: { days: 10, source: 'file' },
  })
})

test('a change that is not committed yet is new today', async () => {
  const { app } = repo([['2026-01-01', file({ key: 'a', rollout: 0 })]])
  writeFileSync(join(app, 'flags.json'), file({ key: 'a', rollout: 100 }, { key: 'b', rollout: 100 }))
  expect(await ages(app)).toEqual({ a: { days: 0, source: 'git' }, b: { days: 0, source: 'git' } })
})

test('entries in the oldest commit are at least that old, also in a shallow clone', async () => {
  const { root } = repo([
    ['2026-01-01', file({ key: 'a', rollout: 0 })],
    ['2026-09-22', file({ key: 'a', rollout: 100, createdAt: '2026-01-01' })],
    ['2026-12-21', file({ key: 'a', rollout: 100, createdAt: '2026-01-01' }, { key: 'b', rollout: 100 })],
  ])
  const clone = folder()
  git(clone, ['clone', '-q', '--depth', '2', pathToFileURL(root).href, '.'])
  expect(await ages(join(clone, 'app'))).toEqual({ a: { days: 100, source: 'at-least' }, b: { days: 10, source: 'git' } })
  // 10 days proves nothing, so then the date it was added counts.
  git(clone, ['fetch', '-q', '--depth', '1'])
  expect(await ages(join(clone, 'app'))).toEqual({ a: { days: 364, source: 'estimated' }, b: { days: null, source: 'none' } })
})

test('history works for XML, past a version that could not be read', async () => {
  const xml = (rollout: string) => `<flags><flag key="a" rollout="${rollout}"/></flags>`
  const { app } = repo([['2026-01-01', xml('off')], ['2026-09-22', xml('on')], ['2026-10-01', xml('broken')], ['2026-11-01', xml('on')]], 'flags.xml')
  expect(await ages(app, { flagFile: 'flags.xml' })).toEqual({ a: { days: 100, source: 'git' } })
})

test('history starts again when the flag file was deleted and made new', async () => {
  const flags = file({ key: 'a', rollout: 100 })
  const { app } = repo([['2026-01-01', file({ key: 'a', rollout: 0 })], ['2026-03-01', null], ['2026-09-22', flags]])
  expect(await ages(app)).toEqual({ a: { days: 100, source: 'at-least' } })
})

test('a flag file that git does not track has no git age', async () => {
  const { app } = repo([['2026-01-01', file({ key: 'a', rollout: 0 })]])
  writeFileSync(join(app, 'local.json'), file({ key: 'a', rollout: 100, createdAt: '2026-09-22' }))
  expect(await ages(app, { flagFile: 'local.json' })).toEqual({ a: { days: 100, source: 'estimated' } })
})
