import { useFlag } from './flags.js'
import { client } from './client.cjs'

export function App({ format }) {
  const table = useFlag('new-table')
  const banner = useFlag(`old-banner`)
  const search = client.useFlag('beta-search')
  const chart = useFlag('fresh-chart')
  const exported = useFlag(`export-${format}`)
  const sticky = useFlag('sticky-header')
  // compact-rows was turned on for everyone last year
  const dark = useFlag('dark-mdoe')
  const extra = useFlag('brand-new-thing')
  return (
    <header className="sticky-header" data-testid="legacy-help-button">
      {table && banner && search && chart && exported && sticky && dark && extra}
    </header>
  )
}
