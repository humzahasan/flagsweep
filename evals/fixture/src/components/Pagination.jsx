const PAGE_SIZES = [25, 50, 100]

export default function Pagination({ view }) {
  const { page, pageCount, start, rows, matches, query, update } = view
  return (
    <nav className="pagination" aria-label="Pages">
      <span>
        {matches.length === 0 ? '0' : `${start + 1}–${start + rows.length}`} of {matches.length}
      </span>
      <span className="spacer" />
      <label>
        Rows{' '}
        <select value={query.pageSize} onChange={(event) => update({ pageSize: Number(event.target.value) })}>
          {PAGE_SIZES.map((size) => (
            <option key={size}>{size}</option>
          ))}
        </select>
      </label>
      <button type="button" disabled={page === 1} onClick={() => update({ page: page - 1 })}>
        Previous
      </button>
      <span>
        Page {page} of {pageCount}
      </span>
      <button type="button" disabled={page === pageCount} onClick={() => update({ page: page + 1 })}>
        Next
      </button>
    </nav>
  )
}
