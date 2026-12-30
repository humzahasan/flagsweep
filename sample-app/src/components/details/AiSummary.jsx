import { formatMoney, formatRelative } from '../../lib/format.js'

export default function AiSummary({ order }) {
  const next = {
    pending: 'Waiting for payment.',
    paid: 'Ready to pack and ship.',
    shipped: 'On its way to the customer.',
    delivered: 'Nothing left to do.',
    refunded: 'The money has been returned.',
  }[order.status]

  return (
    <section className="summary-note">
      <h3>Suggested summary</h3>
      <p>
        {order.customer} ordered {order.quantity} × {order.product.name} {formatRelative(order.placedAt)} for{' '}
        {formatMoney(order.total)}. {next}
      </p>
    </section>
  )
}
