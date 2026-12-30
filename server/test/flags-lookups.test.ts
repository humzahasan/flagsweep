import { describe, expect, test } from 'vitest'
import type { Flag, FlagsView, Run } from '../src/types.ts'
import { daysAgo, finish, get, post, runFlag, settled, start } from './helpers.ts'

const hook = "import file from '../flags.json'\nexport const useFlag = (name) => file.flags.some((f) => f.key === name && f.rollout === 100)\n"
const old = (...names: string[]) => names.map((key) => ({ key, rollout: 100, updatedAt: daysAgo(200) }))

function app(files: Record<string, string>, flags: object[] = old('new-table', 'export-csv', 'gone')) {
  return start({ git: true, files: { 'flags.json': JSON.stringify({ flags }, null, 2), 'src/useFlag.js': hook, ...files } })
}
async function flagsIn(files: Record<string, string>, flags?: object[]) {
  const view = await get<FlagsView>(app(files, flags).app, '/api/flags')
  return { ...view, flag: (name: string): Flag | undefined => view.flags.find((f) => f.name === name) }
}
const use = "import { useFlag } from './useFlag.js'\n"

describe('a name that the code puts together is never offered as unused', () => {
  test.each([
    ['in a constant first', { 'src/A.jsx': `${use}export function A({ format }) {\n  const name = \`export-\${format}\`\n  return useFlag(name)\n}` }],
    ['from a constant and a value', { 'src/A.jsx': `${use}const PREFIX = 'export-'\nexport const A = ({ format }) => useFlag(PREFIX + format)` }],
    ['behind a component', { 'src/Gate.jsx': `${use}export const Gate = ({ flag, children }) => (useFlag(flag) ? children : null)`, 'src/A.jsx': "import { Gate } from './Gate.jsx'\nexport const A = ({ x }) => <Gate flag={`export-${x}`}>Hi</Gate>" }],
    ['behind a component from a path that only the bundler knows', { 'src/Gate.jsx': `${use}export const Gate = ({ flag, children }) => (useFlag(flag) ? children : null)`, 'src/A.jsx': "import { Gate } from '~ui/Gate'\nexport const A = ({ x }) => <Gate flag={`export-${x}`}>Hi</Gate>" }],
    ['behind another hook', { 'src/useExport.js': `${use}export function useExport(kind) {\n  return useFlag(\`export-\${kind}\`)\n}`, 'src/A.jsx': "import { useExport } from './useExport.js'\nexport const A = ({ x }) => useExport(x)" }],
    ['with a renamed function', { 'src/A.jsx': "import { useFlag as useFeature } from './useFlag.js'\nexport const A = ({ x }) => useFeature(`export-${x}`)" }],
    ['with a function that was renamed on export', { 'src/flags.js': "export { useFlag as useFeature } from './useFlag.js'", 'src/A.jsx': "import { useFeature } from './flags.js'\nexport const A = ({ x }) => useFeature(`export-${x}`)" }],
  ])('%s', async (_, files) => {
    const list = await flagsIn(files as unknown as Record<string, string>)
    expect(list.flag('export-csv')).toMatchObject({ group: 'run', usage: { kind: 'dynamic' } })
    expect(list.removableUnused).toEqual(['new-table', 'gone'])
  })

  test.each([
    ['a value from a server', `${use}export const A = ({ item }) => useFlag(item.flag)`, 'src/A.jsx:2'],
    ['a name that is changed on the way', `${use}export const A = () => useFlag(['EXPORT', 'CSV'].join('-').toLowerCase())`, 'src/A.jsx:2'],
    ['a function that is handed on', `${use}export const A = ({ names }) => names.map(useFlag)`, 'src/A.jsx:2'],
    ['a function that is called in a roundabout way', `${use}export const A = ({ names }) => useFlag.apply(null, names)`, 'src/A.jsx:2'],
    ['a component that nothing in the code seems to use', `${use}export const Gate = ({ flag, children }) => (useFlag(flag) ? children : null)`, 'src/A.jsx:2'],
    ['a class component', `${use}export class Gate extends Component { render() { return isOn(this.props.flag) } }\nconst isOn = useFlag`, 'src/A.jsx:2'],
  ])('with %s, nothing is offered, and the reason says where', async (_, code, place) => {
    const list = await flagsIn({ 'src/A.jsx': code })
    expect(list.removableUnused).toEqual([])
    expect(list.flag('gone')).toMatchObject({
      group: 'unused',
      reason: `The code never mentions it, but ${place} looks up a flag by a name that can’t be worked out, so it may still be used.`,
    })
  })

  test('with such a lookup, a name that is written anywhere as a string may be the one', async () => {
    const list = await flagsIn({ 'src/A.jsx': `${use}export const A = ({ item }) => useFlag(item.flag)\nexport const items = [{ flag: 'new-table' }]` })
    expect(list.flag('new-table')).toMatchObject({ group: 'run', usage: { kind: 'dynamic', sites: [{ line: 3, how: 'pattern' }] } })
  })

  test('a name that some other text in the code could turn into', async () => {
    const list = await flagsIn({ 'src/A.jsx': 'export const nameOf = (format) => `export-${format}`' })
    expect(list.flag('export-csv')).toMatchObject({ group: 'unused', reason: 'The code never mentions it, but src/A.jsx:1 could put this name together, so it may still be used.' })
    expect(list.removableUnused).toEqual(['new-table', 'gone'])
  })

  test.each(['src/routes.json', 'src/help.mdx', 'src/more.mts', 'src/more.cts'])('a name that is only in %s', async (path) => {
    const list = await flagsIn({ [path]: path.endsWith('json') ? '{ "flag": "gone" }' : 'export const flag = "gone"' })
    expect(list.flag('gone')!.group).toBe('run')
    expect(list.removableUnused).toEqual(['new-table', 'export-csv'])
  })
})

describe('names kept in one place', () => {
  const flags = [...old('new-table'), { key: 'half', rollout: 30, updatedAt: daysAgo(200) }, { key: 'fresh', rollout: 100, updatedAt: daysAgo(5) }, ...old('gone')]
  const body = 'export const A = () => [useFlag(Flags.Table), useFlag(Flags.Half), useFlag(Flags.Fresh), useFlag(Flags.Ghost)]'
  test.each([
    ['an enum', { 'src/names.ts': "export enum Flags { Table = 'new-table', Half = 'half', Fresh = 'fresh', Ghost = 'ghost' }", 'src/A.jsx': `${use}import { Flags } from './names'\n${body}` }],
    ['an object', { 'src/names.js': "export const Flags = Object.freeze({ Table: 'new-table', Half: 'half', Fresh: 'fresh', Ghost: 'ghost' })", 'src/A.jsx': `${use}import { Flags } from './names.js'\n${body}` }],
    ['constants', { 'src/names.js': "export const Table = 'new-table'\nexport const Half = 'half'\nexport const Fresh = 'fresh'\nexport const Ghost = 'ghost'", 'src/A.jsx': `${use}import * as Flags from './names.js'\n${body}` }],
  ])('%s: every flag is sorted as if its name was written in the call', async (_, files) => {
    const list = await flagsIn(files as unknown as Record<string, string>, flags)
    expect(['new-table', 'half', 'fresh', 'ghost', 'gone'].map((n) => [n, list.flag(n)?.group, list.flag(n)?.usage.kind])).toEqual([
      ['new-table', 'run', 'direct'], ['half', 'stay', 'direct'], ['fresh', 'stay', 'direct'], ['ghost', 'run', 'direct'], ['gone', 'unused', 'none'],
    ])
    expect(list.removableUnused).toEqual(['gone'])
  })

  test('a local value with the same name as a constant is not that constant', async () => {
    const list = await flagsIn({ 'src/A.jsx': `${use}const name = 'new-table'\nexport const A = ({ item }) => { const { name } = item; return useFlag(name) }` })
    expect(list.removableUnused).toEqual([])
  })

  test('a flag component: its flags are direct uses, and missing names are found', async () => {
    const list = await flagsIn({ 'src/Gate.jsx': `${use}export const Gate = ({ flag, children }) => (useFlag(flag) ? children : null)`, 'src/A.jsx': "import { Gate } from './Gate.jsx'\nexport const A = () => <><Gate flag=\"new-table\">Hi</Gate><Gate flag=\"ghost\">Ho</Gate></>" })
    expect(list.flag('new-table')).toMatchObject({ group: 'run', usage: { kind: 'direct' } })
    expect(list.flag('ghost')).toMatchObject({ inFile: false, group: 'run' })
    expect(list.removableUnused).toEqual(['export-csv', 'gone'])
  })
})

describe('a removal must leave no read behind', () => {
  test.each([
    ['a component from a package', "import { Gate } from 'some-flags'\nimport { useFlag } from './useFlag.js'\nexport const A = () => useFlag('new-table') && 1\nexport const B = () => <Gate flag=\"new-table\">Hi</Gate>\n"],
    ['a renamed function', "import { useFlag, useFlag as useFeature } from './useFlag.js'\nexport const A = () => useFlag('new-table') && 1\nexport const B = () => useFeature('new-table')\n"],
    ['a function that the config doesn’t name', "import { isOn } from 'some-flags'\nimport { useFlag } from './useFlag.js'\nexport const A = () => useFlag('new-table') && 1\nexport const B = () => isOn('new-table')\n"],
  ])('through %s', async (_, code) => {
    const { app: server } = start({
      files: { 'flags.json': JSON.stringify({ flags: old('new-table') }), 'src/useFlag.js': hook, 'src/A.jsx': code },
      script: [{ call: 'propose_change', input: { edits: [{ path: 'src/A.jsx', find: "useFlag('new-table') && 1", replace: '1' }] } }, { call: 'run_typecheck' }, finish('keep_on'), finish('hand_over')],
    })
    const { run, events } = await runFlag(server, 'new-table')
    expect(events.find((e) => e.kind === 'refusal')).toMatchObject({ name: 'finish', output: { rule: 'still-used' } })
    expect(run).toMatchObject({ state: 'handed', diff: null })
  })
})

test('the unused diff says how many entries are only partly on', async () => {
  const { app: server } = app({}, [...old('one', 'two'), { key: 'half', rollout: 30, updatedAt: daysAgo(200) }])
  const { run } = await settled(server, (await post(server, '/api/runs/unused')).json<Run>().id)
  expect(run.reason).toContain('1 of them is on for only some users.')
})
