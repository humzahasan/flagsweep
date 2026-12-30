import type { Settings } from './api.ts'
import { Notice } from './ui.tsx'

export function RunsPage(_props: { settings: Settings | null; id: string | null }) {
  return <Notice title="Runs will be listed here" />
}
