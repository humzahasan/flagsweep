import { describe, expect, test } from 'vitest'
import type { ScriptStep } from '../src/models/scripted.ts'
import { daysAgo, finish, goodRun, removeNewTable, runFlag, smallApp, start } from './helpers.ts'

const anyEdit: ScriptStep = { call: 'propose_change', input: { edits: [{ path: 'src/Rest.jsx', find: '.join(', replace: '.concat(' }] } }

describe('what the server refuses', () => {
  test.each([
    ['panic', 'kill-switch'],
    ['half-on', 'rollout'],
    ['fresh', 'too-new'],
    ['undated', 'no-date'],
    ['not-listed', 'not-in-file'],
    ['export-csv', 'dynamic-name'],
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

  test('removing a name that is built at runtime, even together with the code that builds it', async () => {
    const edit = { call: 'propose_change', input: { edits: [{ path: 'src/Rest.jsx', find: 'useFlag(`export-${format}`)', replace: 'true' }] } }
    const { app } = start({ script: [edit, { call: 'run_typecheck' }, finish('keep_on'), finish('hand_over')] })
    const { run, events } = await runFlag(app, 'export-csv')
    expect(events.filter((e) => e.kind === 'refusal').map((e) => (e.output as { rule: string }).rule)).toEqual(['dynamic-name', 'dynamic-name'])
    expect(run).toMatchObject({ state: 'handed', decision: 'hand_over', diff: null })
  })

  test('says how old a flag must be in words that fit one day', async () => {
    const files = { ...smallApp, 'flags.json': JSON.stringify({ flags: [{ key: 'new-table', rollout: 100, updatedAt: daysAgo(1) }] }) }
    const { events } = await runFlag(start({ files, script: [anyEdit, finish('leave')] }).app, 'new-table')
    expect((events.find((e) => e.kind === 'refusal')!.output as { message: string }).message).toBe('"new-table" changed 1 day ago, and it must stay the same for 90 days first. Finish with leave.')
  })

  test('edits outside the source folders and in the flag file', async () => {
    const edit = (path: string) => ({ call: 'propose_change', input: { edits: [{ path, find: 'new-table', replace: '' }] } })
    const { app } = start({ files: { ...smallApp, 'notes.md': 'new-table' }, script: [edit('flags.json'), edit('notes.md'), finish('hand_over')] })
    const { events } = await runFlag(app, 'new-table')
    expect(events.filter((e) => e.kind === 'refusal').map((e) => (e.output as { rule: string }).rule)).toEqual(['outside', 'outside'])
  })
})
