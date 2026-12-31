const presets = [
  { label: 'Ready to ship', on: { status: 'paid' }, off: { status: 'all' } },
  { label: 'This week', on: { days: '7' }, off: { days: 'all' } },
  { label: '$150 and over', on: { minTotal: 150 }, off: { minTotal: 0 } },
]

export default function QuickFilters({ query, onChange }) {
  return (
    <div className="chips" role="group" aria-label="Quick filters">
      {presets.map(({ label, on, off }) => {
        const active = Object.entries(on).every(([key, value]) => query[key] === value)
        return (
          <button key={label} type="button" aria-pressed={active} onClick={() => onChange(active ? off : on)}>
            {label}
          </button>
        )
      })}
    </div>
  )
}
