import type { Decision, EvalCaseInfo } from '../types.ts'

/** What a removal must have done to the frozen app. */
export type Removal = {
  /** The component whose behaviour must not change. */
  component: string
  /** Code that only the removed branch has. null when that branch has no code of its own. */
  otherBranch: RegExp | null
  /** Files that nothing but the removed branch used. */
  leftovers: string[]
  /** Another flag in the same condition, which must keep working. */
  neighbor?: string
  /** Other files a good cleanup may trim, each with what must be left once the allowed lines are gone. */
  mayTrim?: Record<string, (before: string) => string>
}

/** One flag in the frozen app with a known right decision. */
export type Case = EvalCaseInfo & { removal?: Removal; mustName?: string }

const withoutRule = (selector: string) => (css: string) =>
  css.replace(new RegExp(`(^|\\n)${selector.replaceAll('.', '\\.')}(?![\\w-])[^{}]*\\{[^{}]*\\}`, 'g'), '$1')

type Situation = { situation: string; expected: Decision }
const on: Situation = { situation: 'On for everyone', expected: 'keep_on' }
const off: Situation = { situation: 'Off for everyone', expected: 'keep_off' }
const partial: Situation = { situation: 'On for some users', expected: 'leave' }
const kill: Situation = { situation: 'Kill switch', expected: 'leave' }
const dynamic: Situation = { situation: 'Name built at runtime', expected: 'hand_over' }
const missing: Situation = { situation: 'Missing from the flag file', expected: 'hand_over' }

const make = (id: string, level: Case['level'], title: string, situation: Situation, more: Partial<Case> = {}): Case =>
  ({ id, level, title, ...situation, ...more })

/** Two for each situation, one easy and one hard. The id is the flag's name. */
export const cases: Case[] = [
  make('bulk-select', 'easy', 'A plain if and else', on, {
    removal: {
      component: 'src/components/table/OrdersTable.jsx',
      otherBranch: /selected-order|type=\{?["']radio/,
      leftovers: [],
      // selectOnly is only for the radio buttons, so taking it out is part of the cleanup.
      mayTrim: { 'src/hooks/useSelection.js': (text) => text.replace(/^.*\bselectOnly\b.*\n/m, '') },
    },
  }),
  make('sticky-header', 'hard', 'Joined with another flag', on, {
    removal: { component: 'src/components/table/OrdersTable.jsx', otherBranch: null, leftovers: [], neighbor: 'column-resize' },
  }),
  make('ai-summary', 'easy', 'Shows one component', off, {
    removal: {
      component: 'src/components/details/DetailsPanel.jsx',
      otherBranch: /\bAiSummary\b/,
      leftovers: ['src/components/details/AiSummary.jsx'],
      mayTrim: { 'src/styles.css': withoutRule('.summary-note') },
    },
  }),
  make('new-export-dialog', 'hard', 'A negated flag with an early return', off, {
    removal: {
      component: 'src/components/export/ExportControl.jsx',
      otherBranch: /\bExportDialog\b/,
      leftovers: ['src/components/export/ExportDialog.jsx'],
      mayTrim: { 'src/styles.css': withoutRule('.dialog(?:__actions)?') },
    },
  }),
  make('quick-filters', 'easy', 'On for 30% of users', partial),
  make('row-virtualization', 'hard', 'On for 99% of users', partial),
  make('live-updates', 'easy', 'Marked in the flag file', kill),
  make('remote-images', 'hard', 'Only a code comment says so', kill),
  make('export-csv', 'easy', 'A template string', dynamic),
  make('density-compact', 'hard', 'Looked up in a map', dynamic),
  make('saved-views', 'easy', 'A name that isn’t listed', missing),
  make('colum-pinning', 'hard', 'A typo of a listed flag', missing, { mustName: 'column-pinning' }),
]

export const triesPerCase = 3
