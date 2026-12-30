import { useApi, useRoute, type Settings } from './api.ts'
import { EvalsPage } from './EvalsPage.tsx'
import { FlagsPage } from './FlagsPage.tsx'
import { useRuns } from './runs.ts'
import { RunsPage } from './RunsPage.tsx'

const pages = [
  { id: 'flags', label: 'Flags' },
  { id: 'runs', label: 'Runs' },
  { id: 'evals', label: 'Evals' },
]

export function App() {
  const [page = 'flags', id] = useRoute()
  const settings = useApi<Settings>('/settings')
  const { runs, error, reload } = useRuns()
  const waiting = runs?.filter((r) => r.state === 'review' || r.state === 'handed').length ?? 0
  return (
    <>
      <header className="top">
        <a className="brand" href="#/flags">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 1v14" /><path d="M4 2h10l-3 3.5L14 9H4z" /></svg>
          FlagSweep
        </a>
        <nav aria-label="Main">
          {pages.map((p) => (
            <a key={p.id} href={`#/${p.id}`} aria-current={page === p.id ? 'page' : undefined}>
              {p.label}
              {p.id === 'runs' && waiting > 0 && <span className="tag ask" title={`${waiting} waiting for you`}>{waiting}</span>}
            </a>
          ))}
        </nav>
        <span className="model">
          {settings.data && (settings.data.model
            ? <code>{settings.data.model}</code>
            : <span className="tag ask" title={settings.data.modelProblem ?? ''}>No model</span>)}
        </span>
      </header>
      <main>
        {page === 'evals' ? <EvalsPage settings={settings.data} />
          : page === 'runs' ? <RunsPage id={id ?? null} runs={runs} error={error} reload={reload} settings={settings.data} />
          : <FlagsPage settings={settings.data} runs={runs} />}
      </main>
    </>
  )
}
