import { formatDate, formatMoney, formatRelative } from '../../lib/format.js'
import ProductThumb from '../ProductThumb.jsx'
import StatusBadge from '../StatusBadge.jsx'

export function buildColumns({ relativeDates, marginColumn }) {
  const columns = [
    { key: 'id', label: 'Order', width: 110 },
    { key: 'customer', label: 'Customer', width: 170, render: (o) => o.customer },
    {
      key: 'product',
      label: 'Product',
      width: 230,
      render: (o) => (
        <span className="product">
          <ProductThumb product={o.product} />
          {o.product.name}
          {o.quantity > 1 && <small>× {o.quantity}</small>}
        </span>
      ),
    },
    { key: 'status', label: 'Status', width: 120, render: (o) => <StatusBadge status={o.status} /> },
    { key: 'total', label: 'Total', width: 110, numeric: true, render: (o) => formatMoney(o.total) },
    {
      key: 'placedAt',
      label: 'Placed',
      width: 130,
      render: (o) => (relativeDates ? formatRelative(o.placedAt) : formatDate(o.placedAt)),
    },
    { key: 'channel', label: 'Channel', width: 130, render: (o) => o.channel },
    { key: 'city', label: 'City', width: 120, render: (o) => o.city },
  ]
  if (marginColumn) {
    columns.splice(5, 0, {
      key: 'cost',
      label: 'Margin',
      width: 100,
      numeric: true,
      render: (o) => formatMoney(o.total - o.cost),
    })
  }
  return columns
}
