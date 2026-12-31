import { useStoredState } from '../../hooks/useStoredState.js'

export default function SavedViews({ query, onApply }) {
  const [views, setViews] = useStoredState('orders.views', [])

  const save = () => setViews([...views, { name: `View ${views.length + 1}`, query }])

  return (
    <div className="views">
      {views.map((view) => (
        <button key={view.name} type="button" onClick={() => onApply(view.query)}>
          {view.name}
        </button>
      ))}
      <button type="button" className="link" onClick={save}>
        Save this view
      </button>
    </div>
  )
}
