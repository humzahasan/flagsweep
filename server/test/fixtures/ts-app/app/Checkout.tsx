import { isOn, useFlag } from '../lib/flags'

const panels: Record<string, string> = { plan: 'plan-pro' }

export function Checkout({ region, name }: { region: 'eu' | 'us'; name: string }) {
  const fast: boolean = useFlag('one-click' as const)
  const local = isOn('region-' + region)
  // mapped-name is also in the list below
  return <p className="styled-only">{String(fast && local && useFlag(panels[name]!) && useFlag('mapped-name'))}</p>
}
export const other = ['mapped-name']
