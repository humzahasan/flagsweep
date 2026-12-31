import { useEffect, useRef, useState } from 'react'
import { downloadCsv, exportColumns } from '../../lib/exportFiles.js'

export default function ExportDialog({ orders, onClose }) {
  const dialog = useRef(null)
  const [keys, setKeys] = useState(() => exportColumns.map((column) => column.key))

  useEffect(() => {
    dialog.current.showModal()
  }, [])

  const toggle = (key) =>
    setKeys(keys.includes(key) ? keys.filter((other) => other !== key) : [...keys, key])

  const submit = () => {
    downloadCsv(orders, exportColumns.filter((column) => keys.includes(column.key)))
    onClose()
  }

  return (
    <dialog ref={dialog} className="dialog" onClose={onClose}>
      <h2>Export {orders.length} orders</h2>
      <fieldset>
        <legend>Columns to include</legend>
        {exportColumns.map((column) => (
          <label key={column.key}>
            <input type="checkbox" checked={keys.includes(column.key)} onChange={() => toggle(column.key)} />
            {column.label}
          </label>
        ))}
      </fieldset>
      <div className="dialog__actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={keys.length === 0} onClick={submit}>
          Download CSV
        </button>
      </div>
    </dialog>
  )
}
