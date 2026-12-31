import { useEffect, useRef } from 'react'
import { useFlag } from '../../flags/useFlag.js'
import { useColumnWidths } from '../../hooks/useColumnWidths.js'
import { buildColumns } from './columns.jsx'
import TableBody from './TableBody.jsx'
import TableHead from './TableHead.jsx'
import VirtualTableBody from './VirtualTableBody.jsx'

const SELECT_WIDTH = 44
const ROW_HEIGHTS = { compact: 32, comfortable: 44, cozy: 54 }

export default function OrdersTable({ view, selection, density, openId, onOpen }) {
  const bulkSelect = useFlag('bulk-select')
  const stickyHeader = useFlag('sticky-header')
  const columnResize = useFlag('column-resize')
  const rowVirtualization = useFlag('row-virtualization')
  const pinFirstColumn = useFlag('colum-pinning')
  const relativeDates = useFlag('relative-dates')
  const marginColumn = useFlag('margin-column')
  const scroller = useRef(null)

  // A new page or order of rows starts at the top.
  const { page, sortKey, sortDir } = view.query
  useEffect(() => {
    scroller.current.scrollTop = 0
  }, [page, sortKey, sortDir])

  const columns = buildColumns({ relativeDates, marginColumn })
  const { widthOf, resize } = useColumnWidths(columns)
  const tableWidth = columns.reduce((sum, column) => sum + widthOf(column), SELECT_WIDTH)

  let selector
  if (bulkSelect) {
    const ids = view.rows.map((order) => order.id)
    const all = ids.length > 0 && ids.every((id) => selection.selected.has(id))
    selector = {
      header: (
        <input type="checkbox" aria-label="Select all on this page" checked={all} onChange={() => selection.setMany(ids, !all)} />
      ),
      cell: (order) => (
        <input
          type="checkbox"
          aria-label={`Select ${order.id}`}
          checked={selection.selected.has(order.id)}
          onChange={() => selection.toggle(order.id)}
        />
      ),
    }
  } else {
    selector = {
      header: <span className="sr-only">Select</span>,
      cell: (order) => (
        <input
          type="radio"
          name="selected-order"
          aria-label={`Select ${order.id}`}
          checked={selection.selected.has(order.id)}
          onChange={() => selection.selectOnly(order.id)}
        />
      ),
    }
  }

  const classes = ['table-scroll', `table-scroll--${density}`]
  if (stickyHeader && columnResize) classes.push('table-scroll--fixed-head')
  if (pinFirstColumn) classes.push('table-scroll--fixed-first')

  const bodyProps = { rows: view.rows, columns, selector, selected: selection.selected, openId, onOpen }

  return (
    <div ref={scroller} className={classes.join(' ')}>
      <table style={{ width: tableWidth }}>
        <colgroup>
          <col style={{ width: SELECT_WIDTH }} />
          {columns.map((column) => (
            <col key={column.key} style={{ width: widthOf(column) }} />
          ))}
        </colgroup>
        <TableHead
          columns={columns}
          selector={selector}
          query={view.query}
          onSort={view.sortBy}
          onResize={columnResize ? resize : null}
          widthOf={widthOf}
        />
        {rowVirtualization ? (
          <VirtualTableBody {...bodyProps} scroller={scroller} rowHeight={ROW_HEIGHTS[density]} />
        ) : (
          <TableBody {...bodyProps} />
        )}
      </table>
      {view.rows.length === 0 && (
        <p className="empty">No orders match. Try a shorter search or clear the filters.</p>
      )}
    </div>
  )
}
