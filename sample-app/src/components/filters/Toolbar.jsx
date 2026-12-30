import { channels, statuses } from '../../data/orders.js'
import { capitalise } from '../../lib/format.js'
import ExportControl from '../export/ExportControl.jsx'
import DensityPicker from './DensityPicker.jsx'

const statusOptions = [['all', 'Any status'], ...statuses.map((s) => [s, capitalise(s)])]
const channelOptions = [['all', 'Any channel'], ...channels.map((c) => [c, c])]
const dayOptions = [
  ['all', 'Any date'],
  ['7', 'Last 7 days'],
  ['30', 'Last 30 days'],
  ['90', 'Last 90 days'],
]

function SelectFilter({ label, value, options, onChange }) {
  return (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map(([key, text]) => (
        <option key={key} value={key}>
          {text}
        </option>
      ))}
    </select>
  )
}

export default function Toolbar({ view, searchRef, density, onDensity, exportRows, hasSelection }) {
  const { query, update, reset } = view
  const filtered =
    query.search || query.status !== 'all' || query.channel !== 'all' || query.days !== 'all' || query.minTotal > 0

  return (
    <div className="toolbar">
      <input
        ref={searchRef}
        className="search"
        type="search"
        aria-label="Search orders"
        placeholder="Search order, customer, product…"
        value={query.search}
        onChange={(event) => update({ search: event.target.value })}
      />
      <SelectFilter label="Status" value={query.status} options={statusOptions} onChange={(status) => update({ status })} />
      <SelectFilter label="Channel" value={query.channel} options={channelOptions} onChange={(channel) => update({ channel })} />
      <SelectFilter label="Date" value={query.days} options={dayOptions} onChange={(days) => update({ days })} />
      {filtered && (
        <button type="button" className="link" onClick={reset}>
          Clear filters
        </button>
      )}
      <span className="spacer" />
      <DensityPicker density={density} onChange={onDensity} />
      <ExportControl orders={exportRows} hasSelection={hasSelection} />
    </div>
  )
}
