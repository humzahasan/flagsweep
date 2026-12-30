import { useFlag } from '../flags/useFlag.js'
import { formatMoney, formatShortMoney } from '../lib/format.js'

export default function SummaryCards({ orders }) {
  const compactCurrency = useFlag('compact-currency')
  const format = compactCurrency ? formatShortMoney : formatMoney
  const revenue = orders.filter((o) => o.status !== 'refunded').reduce((sum, o) => sum + o.total, 0)
  const toShip = orders.filter((o) => o.status === 'paid').length

  const figures = [
    ['Orders', orders.length],
    ['Revenue', format(revenue)],
    ['Average order', format(orders.length ? revenue / orders.length : 0)],
    ['Waiting to ship', toShip],
  ]

  return (
    <dl className="summary">
      {figures.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}
