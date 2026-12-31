import { formatDate, formatMoney } from '../../lib/format.js'

export default function CustomerHistory({ order, orders, onOpen }) {
  const others = orders.filter((other) => other.email === order.email && other.id !== order.id).slice(0, 5)

  return (
    <section>
      <h3>Other orders from this customer</h3>
      {others.length === 0 ? (
        <p className="muted">This is their first order.</p>
      ) : (
        <ul className="history">
          {others.map((other) => (
            <li key={other.id}>
              <button type="button" className="link" onClick={() => onOpen(other.id)}>
                {other.id}
              </button>
              <span>{formatDate(other.placedAt)}</span>
              <span>{formatMoney(other.total)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
