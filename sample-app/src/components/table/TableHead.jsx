const KEY_STEP = 16

function ColumnResizer({ label, width, onResize }) {
  const startDrag = (event) => {
    event.preventDefault()
    const handle = event.currentTarget
    const startX = event.clientX
    handle.setPointerCapture(event.pointerId)
    const move = (moveEvent) => onResize(width + moveEvent.clientX - startX)
    handle.addEventListener('pointermove', move)
    handle.addEventListener('lostpointercapture', () => handle.removeEventListener('pointermove', move), { once: true })
  }

  const onKeyDown = (event) => {
    if (event.key === 'ArrowLeft') onResize(width - KEY_STEP)
    if (event.key === 'ArrowRight') onResize(width + KEY_STEP)
  }

  return (
    <span
      className="resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label} column`}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={startDrag}
      onKeyDown={onKeyDown}
    />
  )
}

export default function TableHead({ columns, selector, query, onSort, onResize, widthOf }) {
  return (
    <thead>
      <tr>
        <th className="select">{selector.header}</th>
        {columns.map((column) => {
          const sorted = query.sortKey === column.key
          const direction = sorted ? (query.sortDir === 'asc' ? 'ascending' : 'descending') : undefined
          return (
            <th key={column.key} className={column.numeric ? 'numeric' : undefined} aria-sort={direction}>
              <button type="button" className="sort" onClick={() => onSort(column.key)}>
                {column.label}
                <span aria-hidden="true">{sorted ? (query.sortDir === 'asc' ? '↑' : '↓') : ''}</span>
              </button>
              {onResize && (
                <ColumnResizer label={column.label} width={widthOf(column)} onResize={(width) => onResize(column.key, width)} />
              )}
            </th>
          )
        })}
      </tr>
    </thead>
  )
}
