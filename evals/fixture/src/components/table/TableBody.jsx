import OrderRow from './OrderRow.jsx'

export default function TableBody({ rows, columns, selector, selected, openId, onOpen }) {
  return (
    <tbody>
      {rows.map((order) => (
        <OrderRow
          key={order.id}
          order={order}
          columns={columns}
          selector={selector}
          selected={selected.has(order.id)}
          open={order.id === openId}
          onOpen={onOpen}
        />
      ))}
    </tbody>
  )
}
