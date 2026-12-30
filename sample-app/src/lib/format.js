import { AS_OF } from '../data/orders.js'

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const shortMoney = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 1,
})
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

export const formatMoney = (value) => money.format(value)
export const formatShortMoney = (value) => shortMoney.format(value)
export const formatDate = (iso) => day.format(new Date(iso))

export function formatRelative(iso) {
  const hours = Math.round((new Date(iso) - AS_OF) / 3_600_000)
  if (hours > -24) return relative.format(hours, 'hour')
  return relative.format(Math.round(hours / 24), 'day')
}

export const capitalise = (word) => word[0].toUpperCase() + word.slice(1)
