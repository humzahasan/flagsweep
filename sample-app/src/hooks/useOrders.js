import { useEffect, useState } from 'react'
import { orders as snapshot } from '../data/orders.js'

const EVERY = 20_000
const NEXT_STATUS = { pending: 'paid', paid: 'shipped', shipped: 'delivered' }

/** Stands in for a server feed: each tick moves one open order one step on. */
function advance(orders, tick) {
  const open = orders.filter((order) => NEXT_STATUS[order.status])
  if (open.length === 0) return orders
  const chosen = open[(tick * 7) % open.length]
  return orders.map((order) => (order === chosen ? { ...order, status: NEXT_STATUS[order.status] } : order))
}

export function useOrders({ live }) {
  const [feed, setFeed] = useState({ orders: snapshot, tick: 0 })

  useEffect(() => {
    if (!live) return undefined
    const timer = setInterval(() => {
      setFeed(({ orders, tick }) => ({ orders: advance(orders, tick + 1), tick: tick + 1 }))
    }, EVERY)
    return () => clearInterval(timer)
  }, [live])

  const markShipped = (ids) =>
    setFeed((current) => ({
      ...current,
      orders: current.orders.map((order) =>
        ids.has(order.id) && order.status === 'paid' ? { ...order, status: 'shipped' } : order,
      ),
    }))

  return { orders: feed.orders, updates: feed.tick, markShipped }
}
