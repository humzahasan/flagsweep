import { useFlag } from '../../flags/useFlag.js'

const densityFlags = {
  compact: 'density-compact',
  cozy: 'density-cozy',
}

const labels = { comfortable: 'Comfortable', compact: 'Compact', cozy: 'Cozy' }

function DensityButton({ density, current, onChange }) {
  return (
    <button type="button" aria-pressed={density === current} onClick={() => onChange(density)}>
      {labels[density]}
    </button>
  )
}

function OptionalDensity(props) {
  const available = useFlag(densityFlags[props.density])
  return available ? <DensityButton {...props} /> : null
}

export default function DensityPicker({ density, onChange }) {
  return (
    <div className="segmented" role="group" aria-label="Row height">
      <DensityButton density="comfortable" current={density} onChange={onChange} />
      {Object.keys(densityFlags).map((option) => (
        <OptionalDensity key={option} density={option} current={density} onChange={onChange} />
      ))}
    </div>
  )
}
