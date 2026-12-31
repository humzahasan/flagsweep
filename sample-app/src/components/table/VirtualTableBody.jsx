import { useEffect, useState } from 'react'
import OrderRow from './OrderRow.jsx'

const OVERSCAN = 8

/** Draws only the rows near the visible part of the scroll box. */
export default function VirtualTableBody({ rows, columns, selector, selected, openId, onOpen, scroller, rowHeight }) {
  const [box, setBox] = useState({ top: 0, height: 800 })

  useEffect(() => {
    const element = scroller.current
    const measure = () => setBox({ top: element.scrollTop, height: window.innerHeight })
    measure()
    element.addEventListener('scroll', measure, { passive: true })
    window.addEventListener('resize', measure)
    return () => {
      element.removeEventListener('scroll', measure)
      window.removeEventListener('resize', measure)
    }
  }, [scroller])

  const first = Math.max(0, Math.min(rows.length, Math.floor(box.top / rowHeight)) - OVERSCAN)
  const last = Math.min(rows.length, Math.ceil((box.top + box.height) / rowHeight) + OVERSCAN)
  const spacer = (count) =>
    count > 0 && (
      <tr className="spacer-row" aria-hidden="true">
        <td colSpan={columns.length + 1} style={{ height: count * rowHeight }} />
      </tr>
    )

  return (
    <tbody>
      {spacer(first)}
      {rows.slice(first, last).map((order) => (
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
      {spacer(rows.length - last)}
    </tbody>
  )
}
