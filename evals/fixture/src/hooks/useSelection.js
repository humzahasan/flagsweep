import { useState } from 'react'

export function useSelection() {
  const [selected, setSelected] = useState(() => new Set())

  const change = (edit) =>
    setSelected((current) => {
      const next = new Set(current)
      edit(next)
      return next
    })

  return {
    selected,
    toggle: (id) => change((set) => (set.has(id) ? set.delete(id) : set.add(id))),
    selectOnly: (id) => setSelected(new Set([id])),
    setMany: (ids, on) => change((set) => ids.forEach((id) => (on ? set.add(id) : set.delete(id)))),
    clear: () => setSelected(new Set()),
  }
}
