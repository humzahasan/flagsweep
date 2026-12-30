import type { Settings } from './api.ts'
import { Notice } from './ui.tsx'

export function EvalsPage(_props: { settings: Settings | null }) {
  return <Notice title="Eval results will be shown here" />
}
