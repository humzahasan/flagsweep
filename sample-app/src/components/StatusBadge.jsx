import { capitalise } from '../lib/format.js'

export default function StatusBadge({ status }) {
  return <span className={`status status--${status}`}>{capitalise(status)}</span>
}
