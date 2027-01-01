import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'
import { createApp } from '../src/app.ts'
import { loadConfig, type Config } from '../src/config.ts'
import { Store } from '../src/store.ts'
import type { Flag, FlagList } from '../src/types.ts'

const now = new Date('2026-12-31T12:00:00Z')
const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((done) => done()))

function folder() {
  const path = mkdtempSync(join(tmpdir(), 'flags-'))
  cleanups.push(() => rmSync(path, { recursive: true, force: true }))
  return path
}
function copy(fixture: string) {
  const path = folder()
  cpSync(fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url)), path, { recursive: true })
  return path
}
function configFor(target: string, over: Partial<Config> = {}): Config {
  const base = loadConfig(fileURLToPath(new URL('../../flagsweep.config.json', import.meta.url)), {})
  return { ...base, target, ...over }
}
async function get(config: Config) {
  const store = new Store(':memory:')
  cleanups.push(() => store.close())
  return createApp({ config, store, model: null, now: () => now }).inject('/api/flags')
}
async function list(config: Config) {
  const response = await get(config)
  expect(response.statusCode, response.body).toBe(200)
  const body = response.json<FlagList>()
  return { ...body, flag: (name: string): Flag => body.flags.find((f) => f.name === name)! }
}

test('a JavaScript app: every flag is sorted, with the reason', async () => {
  const flags = await list(configFor(copy('js-app')))
  expect(flags).toMatchObject({ flagFile: 'flags.json', language: 'javascript', staleDays: 90 })
  const row = (name: string) => {
    const f = flags.flag(name)
    return [f.group, f.usage.kind, f.age.days, f.age.source, f.reason]
  }
  expect(row('kill-payments')).toEqual(['stay', 'direct', 729, 'file', 'This is a kill switch, so it stays.'])
  expect(row('new-table')).toEqual(['run', 'direct', 210, 'file', 'On for everyone for 210 days.'])
  expect(row('old-banner')).toEqual(['run', 'direct', 210, 'estimated', 'Off for everyone, and added 210 days ago.'])
  expect(row('beta-search')).toEqual(['stay', 'direct', 729, 'file', 'On for 30% of users, so the rollout isn’t finished.'])
  expect(row('fresh-chart')).toEqual(['stay', 'direct', 5, 'file', 'On for everyone for 5 days, which is under the 90 days needed.'])
  expect(row('no-date')).toEqual(['person', 'direct', null, 'none', 'On for everyone, but nothing shows since when.'])
  expect(row('export-csv')).toEqual(['run', 'dynamic', 729, 'file', 'The code may build or look up this name while it runs.'])
  expect(row('gone-sidebar')).toEqual(['unused', 'none', 729, 'file', 'The code never mentions it, and it hasn’t changed for 729 days.'])
  expect(row('gone-yesterday')).toEqual(['unused', 'none', 2, 'file', 'The code never mentions it, but it changed only 2 days ago, so its code may not be in yet.'])
  expect(row('dark-mode')).toEqual(['person', 'none', 729, 'file', 'The code never mentions it, but it asks for “dark-mdoe”, which looks like a misspelling of it.'])
  expect(flags.removableUnused).toEqual(['gone-sidebar'])
})

test('a flag that is called and is also a CSS class is not built at runtime', async () => {
  const flag = (await list(configFor(copy('js-app')))).flag('sticky-header')
  expect(flag).toMatchObject({ group: 'run', reason: 'On for everyone for 729 days.' })
  expect(flag.usage.kind).toBe('direct')
  expect(flag.usage.sites.map((s) => [s.how, s.line])).toEqual([['call', 10], ['text', 15]])
})

test('a name that is only in a comment or a longer word is never unused', async () => {
  const flags = await list(configFor(copy('js-app')))
  expect(flags.flag('compact-rows')).toMatchObject({
    group: 'run',
    reason: 'On for everyone for 729 days. The name only appears as text in the code.',
    usage: { kind: 'text', sites: [{ file: 'src/App.jsx', line: 11, how: 'text', text: '// compact-rows was turned on for everyone last year' }] },
  })
  expect(flags.flag('legacy-help')).toMatchObject({
    group: 'stay',
    reason: 'On for everyone for 5 days, which is under the 90 days needed. The name only appears as text in the code.',
    usage: { kind: 'text' },
  })
})

test('a name the code asks for but the file lacks is a flag too', async () => {
  const flags = await list(configFor(copy('js-app')))
  expect(flags.flag('brand-new-thing')).toEqual({
    name: 'brand-new-thing',
    rollout: null,
    inFile: false,
    others: [],
    permanent: false,
    age: { days: null, source: 'none' },
    usage: { kind: 'direct', doubt: null, sites: [{ file: 'src/App.jsx', line: 13, how: 'call', text: "const extra = useFlag('brand-new-thing')" }] },
    group: 'run',
    reason: 'The code asks for it, but it isn’t in the flag file.',
  })
  expect(flags.flags).toHaveLength(15)
})

test('sites say where each flag is read, in every kind of source file', async () => {
  const flags = await list(configFor(copy('js-app')))
  expect(flags.flag('no-date').usage.sites).toEqual([{ file: 'src/components/Extra.mjs', line: 2, how: 'call', text: "export const noDate = () => useFlag('no-date') && useFlag('kill-payments')" }])
  expect(flags.flag('beta-search').usage.sites).toMatchObject([{ file: 'src/App.jsx', line: 7, how: 'call' }])
  expect(flags.flag('export-csv').usage.sites).toMatchObject([{ file: 'src/App.jsx', line: 9, how: 'pattern' }])
})

test('a TypeScript app with an XML flag file, mapped fields and two flag functions', async () => {
  const config = configFor(copy('ts-app'), { source: ['app', 'lib'], flagFile: 'flags.xml', flagFunctions: ['useFlag', 'isOn'], fields: { name: 'id', rollout: 'percent', changedAt: 'modified' } })
  const flags = await list(config)
  expect(flags.language).toBe('typescript')
  expect(flags.flags.map((f) => [f.name, f.usage.kind, f.group])).toEqual([
    ['one-click', 'direct', 'run'],
    ['region-eu', 'dynamic', 'run'],
    ['region-us', 'dynamic', 'run'],
    // The only name in a map, but the key is only known at runtime.
    ['plan-pro', 'dynamic', 'run'],
    ['mapped-name', 'direct', 'run'],
    // A CSS class is not somewhere a lookup finds names.
    ['styled-only', 'text', 'run'],
    ['plain-unused', 'none', 'unused'],
  ])
  expect(flags.flag('mapped-name').usage.sites.map((s) => [s.line, s.how])).toEqual([[9, 'call'], [11, 'string'], [8, 'text']])
})

test('symlinks that leave the target are not read', async () => {
  const target = copy('js-app')
  const outside = folder()
  writeFileSync(join(outside, 'other.js'), "useFlag('gone-sidebar')")
  symlinkSync(outside, join(target, 'src/outside'))
  symlinkSync(join(outside, 'other.js'), join(target, 'src/other.js'))
  symlinkSync(join(target, 'src'), join(target, 'src/loop'))
  const flags = await list(configFor(target))
  expect(flags.flag('gone-sidebar').usage).toEqual({ kind: 'none', sites: [], doubt: null })
  expect(flags.flag('new-table').usage.sites).toHaveLength(1)
})

test.each([
  [{ flagFile: 'missing.json' }, /no flag file.*missing\.json.*"flagFile"/],
  [{ source: ['nowhere'] }, /no source folder.*nowhere.*"source"/],
])('a wrong path in the config is explained: %o', async (over, message) => {
  const response = await get(configFor(copy('js-app'), over))
  expect(response.statusCode).toBe(400)
  expect(response.json().error).toMatch(message)
})

test('a bad rollout is an error that names the flag and the value', async () => {
  const target = folder()
  mkdirSync(join(target, 'src'))
  writeFileSync(join(target, 'flags.json'), '[{"key": "half-done", "rollout": "half"}]')
  const response = await get(configFor(target))
  expect(response.statusCode).toBe(400)
  expect(response.json().error).toMatch(/half-done.*"half"/)
})

test('the list follows every change to the code and the flag file', async () => {
  const target = folder()
  mkdirSync(join(target, 'src'))
  const flagFile = (rollout: number) => writeFileSync(join(target, 'flags.json'), JSON.stringify([{ key: 'one', rollout, createdAt: '2026-01-01' }, { key: 'two', rollout: 100, createdAt: '2026-01-01' }]))
  const code = (name: string) => writeFileSync(join(target, 'src/A.js'), `useFlag('${name}')`)
  const groups = async () => (await list(configFor(target))).flags.map((f) => `${f.name} ${f.group}`)
  flagFile(100)
  code('one')
  expect(await groups()).toEqual(['one run', 'two unused'])
  expect(await groups()).toEqual(['one run', 'two unused'])
  code('two') // just as long as before
  expect(await groups()).toEqual(['one unused', 'two run'])
  writeFileSync(join(target, 'src/B.js'), "useFlag('one')")
  expect(await groups()).toEqual(['one run', 'two run'])
  flagFile(30)
  expect(await groups()).toEqual(['one stay', 'two run'])
  rmSync(join(target, 'src/A.js'))
  expect(await groups()).toEqual(['one stay', 'two unused'])
})
