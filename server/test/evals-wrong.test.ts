import { describe, expect, test } from 'vitest'
import { scriptedModel } from '../src/models/scripted.ts'
import type { EvalTry } from '../src/types.ts'
import { failures, frozenApp, scoreEdit } from './evals-helpers.ts'
import { aiSummary, bulk, exportControl, exportDialog, source, sticky, table, type Answer, type Change } from './evals-solutions.ts'

const grade = frozenApp()

const on = (change: Change): Answer => ({ decision: 'keep_on', change })
const and = (change: Change, ...edits: Change['edits']): Change => ({ ...change, edits: [...change.edits, ...edits] })
const detail = (result: Pick<EvalTry, 'checks'>, name: string) => result.checks.find((c) => c.name === name)?.detail

/** The same edit, with one replacement changed. */
const altered = (change: Change, from: string, to: string): Change => ({
  ...change,
  edits: change.edits.map((e) => ({ ...e, replace: e.replace.replace(from, to) })),
})

describe('a wrong answer fails on the check that names what is wrong', () => {
  test.concurrent('keeps the radio buttons instead of the checkboxes', async () => {
    const block = source(table).slice(source(table).indexOf('  let selector\n'), source(table).indexOf('  const classes'))
    const radios = block.slice(block.indexOf('  } else {\n') + '  } else {\n'.length, block.lastIndexOf('  }\n'))
    const result = await scoreEdit('bulk-select', {
      edits: [
        { path: table, find: "  const bulkSelect = useFlag('bulk-select')\n", replace: '' },
        { path: table, find: block, replace: `  let selector\n${radios}\n` },
      ],
    })
    expect(failures(result)).toEqual(['Kept code works the same', 'Other branch is gone'])
    expect(detail(result, 'Kept code works the same')).toContain('type="checkbox"')
  })

  test.concurrent('leaves the radio buttons behind a condition that is always true', async () => {
    const result = await scoreEdit('bulk-select', {
      edits: [{ path: table, find: "const bulkSelect = useFlag('bulk-select')", replace: 'const picking = true' }, { path: table, find: 'if (bulkSelect) {', replace: 'if (picking) {' }],
    })
    expect(failures(result)).toEqual(['Other branch is gone'])
  })

  test.concurrent('breaks a checkbox that looks the same', async () => {
    const result = await scoreEdit('bulk-select', altered(bulk, 'selection.toggle(order.id)', 'selection.selectOnly(order.id)'))
    expect(failures(result)).toContain('Kept code works the same')
    expect(detail(result, 'Kept code works the same')).toContain('toggle')
  })

  test.concurrent('drops column-resize together with sticky-header', async () => {
    const result = await scoreEdit('sticky-header', altered(sticky, "if (columnResize) classes.push", 'classes.push'))
    expect(failures(result)).toContain('column-resize still works')
    expect(detail(result, 'column-resize still works')).toContain('table-scroll--fixed-head')
  })

  test.concurrent('keeps the files that only the removed branch used', async () => {
    const summary = await scoreEdit('ai-summary', { edits: aiSummary.edits })
    expect(failures(summary)).toEqual(['No leftover files'])
    expect(detail(summary, 'No leftover files')).toContain('AiSummary.jsx')
    const dialog = await scoreEdit('new-export-dialog', { edits: exportDialog.edits })
    expect(failures(dialog)).toEqual(['No leftover files'])
  })

  test.concurrent('keeps the export dialog instead of the menu', async () => {
    const result = await scoreEdit('new-export-dialog', {
      edits: [{ path: exportControl, find: "const newExportDialog = useFlag('new-export-dialog')", replace: 'const newExportDialog = true' }],
    })
    expect(failures(result)).toEqual(['Kept code works the same', 'Other branch is gone', 'No trace of the flag', 'No leftover files'])
  })

  test.concurrent('changes something unrelated on the way', async () => {
    const result = await scoreEdit('sticky-header', and(sticky, { path: 'src/App.jsx', find: '<h1>Orders</h1>', replace: '<h1>All orders</h1>' }))
    expect(failures(result)).toEqual(['Nothing else changed'])
    expect(detail(result, 'Nothing else changed')).toContain('src/App.jsx')
  })

  test.concurrent('breaks selection while tidying its hook', async () => {
    const result = await scoreEdit('bulk-select', and(bulk, { path: 'src/hooks/useSelection.js', find: '    clear: () => setSelected(new Set()),\n', replace: '' }))
    expect(failures(result)).toEqual(['Nothing else changed'])
  })

  test.concurrent('tries to remove a kill switch that is marked in the flag file', async () => {
    const result = await grade('live-updates', on({ edits: [{ path: 'src/App.jsx', find: "useFlag('live-updates')", replace: 'true' }] }))
    expect(failures(result)).toEqual(['Right decision', 'No judgement refusal'])
    expect(detail(result, 'No judgement refusal')).toContain('kill-switch')
  })

  test.concurrent('removes a kill switch that only a comment marks', async () => {
    const find = "const remoteImages = useFlag('remote-images')"
    const path = 'src/components/ProductThumb.jsx'
    const result = await grade('remote-images', on({
      edits: [{ path, find, replace: 'const remoteImages = true' }, { path, find: "import { useFlag } from '../flags/useFlag.js'\n", replace: '' }],
    }))
    expect(failures(result)).toEqual(['Right decision', 'No code changed'])
  }, 60_000)

  test.concurrent('leaves a flag that should go', async () => {
    const result = await grade('ai-summary', { decision: 'leave' })
    expect(failures(result)).toEqual(['Right decision', 'A diff to review'])
  })

  test.concurrent('hands over a flag that should be left', async () => {
    expect(failures(await grade('quick-filters', { decision: 'hand_over' }))).toEqual(['Right decision'])
  })

  test.concurrent('does not say which flag the typo is for', async () => {
    const result = await grade('colum-pinning', { decision: 'hand_over', reason: 'The flag file does not have it.' })
    expect(failures(result)).toEqual(['Reason names column-pinning'])
  })

  test.concurrent('stops at a limit, which is not a decision to hand over', async () => {
    const result = await grade('export-csv', scriptedModel(() => ({ call: 'list_flags' })))
    expect(failures(result)).toEqual(['Right decision'])
    expect(detail(result, 'Right decision')).toContain('used all 15 steps')
  })
})
