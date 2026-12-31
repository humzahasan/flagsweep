import { AS_OF } from '../data/orders.js'

export const emptyQuery = {
  search: '',
  status: 'all',
  channel: 'all',
  days: 'all',
  minTotal: 0,
  sortKey: 'placedAt',
  sortDir: 'desc',
  page: 1,
  pageSize: 25,
}

export function filterOrders(orders, query) {
  const text = query.search.trim().toLowerCase()
  const since = query.days === 'all' ? 0 : AS_OF.getTime() - Number(query.days) * 86_400_000
  return orders.filter(
    (order) =>
      (query.status === 'all' || order.status === query.status) &&
      (query.channel === 'all' || order.channel === query.channel) &&
      order.total >= query.minTotal &&
      new Date(order.placedAt).getTime() >= since &&
      (!text ||
        [order.id, order.customer, order.email, order.city, order.product.name].some((value) =>
          value.toLowerCase().includes(text),
        )),
  )
}

export function sortOrders(orders, { sortKey, sortDir }) {
  const read = (order) => (sortKey === 'product' ? order.product.name : order[sortKey])
  const direction = sortDir === 'asc' ? 1 : -1
  return [...orders].sort((a, b) => {
    const left = read(a)
    const right = read(b)
    const result = typeof left === 'number' ? left - right : left.localeCompare(right)
    return result * direction
  })
}

export function paginate(orders, { page, pageSize }) {
  const pageCount = Math.max(1, Math.ceil(orders.length / pageSize))
  const current = Math.min(page, pageCount)
  const start = (current - 1) * pageSize
  return { rows: orders.slice(start, start + pageSize), page: current, pageCount, start }
}
