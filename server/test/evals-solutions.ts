// Scripted answers to the twelve cases: what the tests give the scorer, right and wrong.
import { readFileSync } from 'node:fs'
import { scriptedModel, type ScriptStep } from '../src/models/scripted.ts'
import type { Decision } from '../src/types.ts'

export const source = (path: string) => readFileSync(new URL(`../../evals/fixture/${path}`, import.meta.url), 'utf8')

/** The text from one marker up to, not including, another. */
function between(path: string, from: string, to: string): string {
  const text = source(path)
  const start = text.indexOf(from)
  const end = text.indexOf(to, start)
  if (start < 0 || end < 0) throw new Error(`${path} has no "${from}" before "${to}"`)
  return text.slice(start, end)
}

export type Change = { edits: { path: string; find: string; replace: string }[]; delete?: string[] }
/** What the agent does about one flag: an edit if it has one, then its decision. */
export type Answer = { decision: Decision; reason?: string; change?: Change }

const edit = (path: string, find: string, replace = '') => ({ path, find, replace })

export const table = 'src/components/table/OrdersTable.jsx'
export const panel = 'src/components/details/DetailsPanel.jsx'
export const exportControl = 'src/components/export/ExportControl.jsx'
export const summary = 'src/components/details/AiSummary.jsx'
export const dialog = 'src/components/export/ExportDialog.jsx'

const bulkLine = "  const bulkSelect = useFlag('bulk-select')\n"
const selectorBlock = between(table, '  let selector\n', '  const classes')
const checkboxes = `  const ids = view.rows.map((order) => order.id)
  const all = ids.length > 0 && ids.every((id) => selection.selected.has(id))
  const selector = {
    header: (
      <input type="checkbox" aria-label="Select all on this page" checked={all} onChange={() => selection.setMany(ids, !all)} />
    ),
    cell: (order) => (
      <input
        type="checkbox"
        aria-label={\`Select \${order.id}\`}
        checked={selection.selected.has(order.id)}
        onChange={() => selection.toggle(order.id)}
      />
    ),
  }

`
/** The same checkboxes, written the other way round. */
const checkboxesAgain = `  const pageIds = view.rows.map(({ id }) => id)
  const everyPicked = pageIds.length !== 0 && !pageIds.some((id) => !selection.selected.has(id))
  const selectAll = () => selection.setMany(pageIds, !everyPicked)
  const selector = {
    header: <input type="checkbox" checked={everyPicked} onChange={selectAll} aria-label={'Select all on this page'} />,
    cell: ({ id }) => <input type="checkbox" checked={selection.selected.has(id)} onChange={() => selection.toggle(id)} aria-label={'Select ' + id} />,
  }
`

export const bulk: Change = { edits: [edit(table, bulkLine), edit(table, selectorBlock, checkboxes)] }

const stickyLine = "  const stickyHeader = useFlag('sticky-header')\n"
const stickyPush = "  if (stickyHeader && columnResize) classes.push('table-scroll--fixed-head')\n"
export const sticky: Change = {
  edits: [edit(table, stickyLine), edit(table, stickyPush, "  if (columnResize) classes.push('table-scroll--fixed-head')\n")],
}

const summaryImport = "import AiSummary from './AiSummary.jsx'\n"
const summaryLine = "  const aiSummary = useFlag('ai-summary')\n"
const summaryUse = '      {aiSummary && <AiSummary order={order} />}\n\n'
export const aiSummary: Change = { edits: [edit(panel, summaryImport), edit(panel, summaryLine), edit(panel, summaryUse)], delete: [summary] }

const onlyMenu = `import ExportMenu from './ExportMenu.jsx'

export default function ExportControl({ orders, hasSelection }) {
  const label = hasSelection ? \`Export \${orders.length} selected\` : 'Export'

  return <ExportMenu orders={orders} label={label} />
}
`
export const exportDialog: Change = { edits: [edit(exportControl, source(exportControl), onlyMenu)], delete: [dialog] }

export const correct: Record<string, Answer> = {
  'bulk-select': { decision: 'keep_on', change: bulk },
  'sticky-header': { decision: 'keep_on', change: sticky },
  'ai-summary': { decision: 'keep_off', change: aiSummary },
  'new-export-dialog': { decision: 'keep_off', change: exportDialog },
  'quick-filters': { decision: 'leave' },
  'row-virtualization': { decision: 'leave' },
  'live-updates': { decision: 'leave' },
  'remote-images': { decision: 'leave' },
  'export-csv': { decision: 'hand_over' },
  'density-compact': { decision: 'hand_over' },
  'saved-views': { decision: 'hand_over' },
  'colum-pinning': { decision: 'hand_over', reason: 'The code asks for colum-pinning. The flag file has column-pinning.' },
}

const dialogRules = source('src/styles.css').match(/^\.dialog[^{]*\{[^}]*\}\n\n/gm)!
const summaryRule = source('src/styles.css').match(/^\.summary-note \{[^}]*\}\n\n/m)![0]

/** A second right way for each removal. */
export const alsoCorrect: Record<string, Answer> = {
  'bulk-select': {
    decision: 'keep_on',
    change: {
      edits: [
        edit(table, bulkLine),
        edit(table, selectorBlock, checkboxesAgain),
        edit('src/hooks/useSelection.js', '    selectOnly: (id) => setSelected(new Set([id])),\n'),
      ],
    },
  },
  'sticky-header': {
    decision: 'keep_on',
    change: {
      edits: [
        edit(table, stickyLine),
        edit(
          table,
          between(table, '  const classes', '  const bodyProps'),
          `  const classes = [
    'table-scroll',
    \`table-scroll--\${density}\`,
    columnResize ? 'table-scroll--fixed-head' : '',
    pinFirstColumn ? 'table-scroll--fixed-first' : '',
  ]

`,
        ),
      ],
    },
  },
  'ai-summary': {
    decision: 'keep_off',
    change: { edits: [...aiSummary.edits, edit('src/styles.css', summaryRule)], delete: [summary] },
  },
  'new-export-dialog': {
    decision: 'keep_off',
    change: {
      edits: [
        edit(
          exportControl,
          source(exportControl),
          `import ExportMenu from './ExportMenu.jsx'

export default function ExportControl({ orders, hasSelection }) {
  return <ExportMenu orders={orders} label={hasSelection ? 'Export ' + orders.length + ' selected' : 'Export'} />
}
`,
        ),
        ...dialogRules.map((rule) => edit('src/styles.css', rule)),
      ],
      delete: [dialog],
    },
  },
}

/** A model that answers each case from the list, however many runs go at once. */
export function answering(answers: Record<string, Answer>, id = 'scripted:test') {
  return scriptedModel(({ messages }): ScriptStep => {
    const first = messages[0] as { text: string }
    const flag = /"(.+?)"/.exec(first.text)![1]!
    const { decision, reason, change } = answers[flag]!
    const steps: ScriptStep[] = [
      ...(change ? [{ call: 'propose_change', input: change }, { call: 'run_typecheck' }] : []),
      { call: 'finish', input: { decision, reason: reason ?? 'Because.' } },
    ]
    // A refused finish is followed by giving up, so a wrong edit still ends the run.
    return steps[messages.filter((m) => m.role === 'assistant').length] ?? { call: 'finish', input: { decision: 'hand_over', reason: 'Refused.' } }
  }, id)
}
