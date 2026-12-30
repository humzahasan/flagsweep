import { useMemo, useState } from 'react'
import { emptyQuery, filterOrders, paginate, sortOrders } from '../lib/queryOrders.js'

export function useOrderQuery(orders) {
  const [query, setQuery] = useState(emptyQuery)

  // Any change to what is shown goes back to the first page.
  const update = (changes) => setQuery((current) => ({ ...current, page: 1, ...changes }))

  const sortBy = (sortKey) =>
    update({ sortKey, sortDir: query.sortKey === sortKey && query.sortDir === 'asc' ? 'desc' : 'asc' })

  const matches = useMemo(() => sortOrders(filterOrders(orders, query), query), [orders, query])

  return {
    query,
    update,
    sortBy,
    reset: () => setQuery({ ...emptyQuery, pageSize: query.pageSize }),
    matches,
    ...paginate(matches, query),
  }
}
