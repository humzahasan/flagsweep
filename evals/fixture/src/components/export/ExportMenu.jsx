import { useEffect, useRef, useState } from 'react'
import { downloadCsv, printOrders } from '../../lib/exportFiles.js'
import { useFlag } from '../../flags/useFlag.js'

const formats = [
  { format: 'csv', label: 'CSV file', run: downloadCsv },
  { format: 'pdf', label: 'PDF (print)', run: printOrders },
]

function FormatOption({ format, label, onSelect }) {
  const available = useFlag(`export-${format}`)
  if (!available) return null

  return (
    <li>
      <button type="button" onClick={onSelect}>
        {label}
      </button>
    </li>
  )
}

export default function ExportMenu({ orders, label }) {
  const [open, setOpen] = useState(false)
  const root = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    const close = (event) => {
      if (event.key === 'Escape' || (event.type === 'pointerdown' && !root.current.contains(event.target))) {
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])

  return (
    <div className="menu" ref={root}>
      <button type="button" aria-expanded={open} disabled={orders.length === 0} onClick={() => setOpen(!open)}>
        {label} ▾
      </button>
      {open && (
        <ul className="menu__list">
          {formats.map(({ format, label: text, run }) => (
            <FormatOption
              key={format}
              format={format}
              label={text}
              onSelect={() => {
                setOpen(false)
                run(orders)
              }}
            />
          ))}
        </ul>
      )}
    </div>
  )
}
