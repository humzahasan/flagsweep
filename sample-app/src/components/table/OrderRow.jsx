export default function OrderRow({ order, columns, selector, selected, open, onOpen }) {
  const onClick = (event) => {
    if (!event.target.closest('input, button')) onOpen(order.id)
  }

  return (
    <tr className={open ? 'is-open' : selected ? 'is-selected' : undefined} onClick={onClick}>
      <td className="select">{selector.cell(order)}</td>
      {columns.map((column) => (
        <td key={column.key} className={column.numeric ? 'numeric' : undefined}>
          {column.key === 'id' ? (
            <button type="button" className="link" onClick={() => onOpen(order.id)}>
              {order.id}
            </button>
          ) : (
            column.render(order)
          )}
        </td>
      ))}
    </tr>
  )
}
