import { useFlag } from '../flags/useFlag.js'
import { formatMoney } from '../lib/format.js'

export default function SelectionBar({ orders, onClear, onShip }) {
  const bulkFulfil = useFlag('bulk-fulfil')
  if (orders.length === 0) return null

  const total = orders.reduce((sum, order) => sum + order.total, 0)
  const ready = orders.filter((order) => order.status === 'paid').length

  return (
    <div className="selection-bar" role="status">
      <span>
        <strong>{orders.length} selected</strong> · {formatMoney(total)}
      </span>
      {bulkFulfil && ready > 0 && (
        <button type="button" onClick={() => onShip(new Set(orders.map((o) => o.id)))}>
          Mark {ready} paid as shipped
        </button>
      )}
      <button type="button" className="link" onClick={onClear}>
        Clear selection
      </button>
    </div>
  )
}
