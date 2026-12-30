import { formatDate, formatMoney } from './format.js'

export const exportColumns = [
  { key: 'id', label: 'Order', read: (o) => o.id },
  { key: 'placedAt', label: 'Date', read: (o) => o.placedAt.slice(0, 10) },
  { key: 'customer', label: 'Customer', read: (o) => o.customer },
  { key: 'email', label: 'Email', read: (o) => o.email },
  { key: 'city', label: 'City', read: (o) => o.city },
  { key: 'channel', label: 'Channel', read: (o) => o.channel },
  { key: 'product', label: 'Product', read: (o) => o.product.name },
  { key: 'quantity', label: 'Quantity', read: (o) => o.quantity },
  { key: 'status', label: 'Status', read: (o) => o.status },
  { key: 'total', label: 'Total (USD)', read: (o) => o.total.toFixed(2) },
]

function csvCell(value) {
  let text = String(value)
  // Spreadsheets run cells that start like a formula.
  if (/^[=+\-@]/.test(text)) text = `'${text}`
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function toCsv(orders, columns = exportColumns) {
  const lines = [
    columns.map((column) => column.label),
    ...orders.map((order) => columns.map((column) => column.read(order))),
  ]
  return lines.map((line) => line.map(csvCell).join(',')).join('\r\n')
}

export function downloadCsv(orders, columns) {
  const url = URL.createObjectURL(new Blob([toCsv(orders, columns)], { type: 'text/csv' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'orders.csv'
  link.click()
  URL.revokeObjectURL(url)
}

/** The browser's print window can save the sheet as a PDF. */
export function printSheet(title, header, rows) {
  const sheet = document.createElement('div')
  sheet.className = 'print-sheet'
  const heading = sheet.appendChild(document.createElement('h1'))
  heading.textContent = title
  const table = sheet.appendChild(document.createElement('table'))
  for (const [index, cells] of [header, ...rows].entries()) {
    const row = table.insertRow()
    for (const value of cells) {
      const cell = row.appendChild(document.createElement(index === 0 ? 'th' : 'td'))
      cell.textContent = value
    }
  }
  document.body.appendChild(sheet)
  window.addEventListener('afterprint', () => sheet.remove(), { once: true })
  window.print()
}

export function printOrders(orders) {
  printSheet(
    'Orders',
    ['Order', 'Date', 'Customer', 'Product', 'Status', 'Total'],
    orders.map((o) => [o.id, formatDate(o.placedAt), o.customer, o.product.name, o.status, formatMoney(o.total)]),
  )
}
