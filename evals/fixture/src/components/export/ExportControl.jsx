import { useState } from 'react'
import { useFlag } from '../../flags/useFlag.js'
import ExportDialog from './ExportDialog.jsx'
import ExportMenu from './ExportMenu.jsx'

export default function ExportControl({ orders, hasSelection }) {
  const newExportDialog = useFlag('new-export-dialog')
  const [open, setOpen] = useState(false)
  const label = hasSelection ? `Export ${orders.length} selected` : 'Export'

  if (!newExportDialog) return <ExportMenu orders={orders} label={label} />

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && <ExportDialog orders={orders} onClose={() => setOpen(false)} />}
    </>
  )
}
