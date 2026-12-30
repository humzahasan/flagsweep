import type { Settings } from './api.ts'
import { Notice } from './ui.tsx'

export function FlagsPage(_props: { settings: Settings | null }) {
  return <Notice title="Flags in your repo will be listed here" />
}
