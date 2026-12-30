import { useEffect, useRef } from 'react'
import { useFlag } from '../../flags/useFlag.js'
import { formatDate, formatMoney } from '../../lib/format.js'
import { printSheet } from '../../lib/exportFiles.js'
import StatusBadge from '../StatusBadge.jsx'
import AiSummary from './AiSummary.jsx'
import CustomerHistory from './CustomerHistory.jsx'
import OrderNotes from './OrderNotes.jsx'
import StatusTimeline from './StatusTimeline.jsx'

const DAY = 86_400_000

export default function DetailsPanel({ order, orders, onOpen, onClose }) {
  const aiSummary = useFlag('ai-summary')
  const copyOrderId = useFlag('copy-order-id')
  const statusTimeline = useFlag('status-timeline')
  const deliveryEstimate = useFlag('delivery-estimate')
  const customerHistory = useFlag('customer-history')
  const orderNotes = useFlag('order-notes')
  const printPackingSlip = useFlag('print-packing-slip')
  const closeButton = useRef(null)

  useEffect(() => {
    const before = document.activeElement
    closeButton.current.focus()
    return () => before?.focus()
  }, [])

  useEffect(() => {
    const onKey = (event) => event.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const facts = [
    ['Placed', formatDate(order.placedAt)],
    ['Channel', order.channel],
    ['Email', order.email],
    ['Ship to', order.city],
    ['Item', `${order.product.name} × ${order.quantity}`],
    ['Total', formatMoney(order.total)],
  ]
  if (deliveryEstimate && order.status !== 'delivered' && order.status !== 'refunded') {
    const due = new Date(new Date(order.placedAt).getTime() + 5 * DAY)
    facts.push(['Due by', formatDate(due.toISOString())])
  }

  const printSlip = () =>
    printSheet(`Packing slip ${order.id}`, ['Customer', 'City', 'Item', 'Quantity'], [
      [order.customer, order.city, order.product.name, order.quantity],
    ])

  return (
    <aside className="details" aria-label={`Order ${order.id}`}>
      <header>
        <div>
          <h2>{order.id}</h2>
          <p>{order.customer}</p>
        </div>
        <StatusBadge status={order.status} />
        <button type="button" ref={closeButton} onClick={onClose}>
          Close
        </button>
      </header>

      {(copyOrderId || printPackingSlip) && (
        <div className="details__actions">
          {copyOrderId && (
            <button type="button" onClick={() => navigator.clipboard?.writeText(order.id)}>
              Copy order number
            </button>
          )}
          {printPackingSlip && (
            <button type="button" onClick={printSlip}>
              Print packing slip
            </button>
          )}
        </div>
      )}

      {aiSummary && <AiSummary order={order} />}

      <dl className="facts">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>

      {statusTimeline && <StatusTimeline order={order} />}
      {orderNotes && <OrderNotes orderId={order.id} />}
      {customerHistory && <CustomerHistory order={order} orders={orders} onOpen={onOpen} />}
    </aside>
  )
}
