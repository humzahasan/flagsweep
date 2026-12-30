import { useEffect } from 'react'
import { useFlag } from '../flags/useFlag.js'
import { useStoredState } from '../hooks/useStoredState.js'
import { viewer } from '../session/viewer.js'

export default function AppHeader({ live, updates }) {
  const darkModeToggle = useFlag('dark-mode-toggle')
  const [theme, setTheme] = useStoredState('orders.theme', 'system')

  useEffect(() => {
    if (theme === 'system') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
  }, [theme])

  return (
    <header className="app-header">
      <strong className="brand">Fernhill Supply</strong>
      {live && (
        <span className="live" title="Order statuses refresh on their own">
          <span className="live__dot" aria-hidden="true" />
          Live{updates > 0 && ` · ${updates} ${updates === 1 ? 'change' : 'changes'}`}
        </span>
      )}
      <span className="spacer" />
      {darkModeToggle && (
        <label className="theme">
          <span className="sr-only">Theme</span>
          <select value={theme} onChange={(event) => setTheme(event.target.value)}>
            <option value="system">System theme</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
      )}
      <span className="viewer">
        {viewer.name}
        <small>{viewer.role}</small>
      </span>
    </header>
  )
}
