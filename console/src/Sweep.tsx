import { useCallback, useEffect, useState } from 'react'
import { api, useApi, useLive, type FlagsView, type Settings, type SweepStatus } from './api.ts'
import { money, Notice } from './ui.tsx'

type Props = { list: FlagsView; settings: Settings; reloadFlags: () => void }

/** Starts a sweep, and shows how far the current one is. */
export function Sweep({ list, settings, reloadFlags }: Props) {
  const { data: sweep, reload } = useApi<SweepStatus | null>('/sweep')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const running = sweep?.state === 'running'

  useLive({ onMessage: ({ event }) => { if (event.kind === 'state') void reload() } })
  // Pausing and ending come just after the last run's own event, so look again while it runs.
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => void reload(), 2000)
    return () => {
      clearInterval(timer)
      // It ended or was paused, so other flags may be waiting for a run now.
      reloadFlags()
    }
  }, [running, reload, reloadFlags])

  const send = useCallback(async (path: string) => {
    setBusy(true)
    setError(null)
    try {
      await api(path, {})
      await reload()
      reloadFlags()
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }, [reload, reloadFlags])

  const { counts } = sweep ?? {}
  const done = counts ? counts.review + counts.handed + counts.left + counts.approved + counts.rejected : 0
  const total = counts ? done + counts.running + counts.queued : 0
  const more = sweep ? sweep.nextLimit - sweep.costLimit : 0
  const n = list.sweepable.length

  return (
    <section className="sweep" aria-label="Sweep">
      {sweep && sweep.state !== 'done' ? (
        <>
          <div className="sweep-text">
            <h2>{running ? 'Sweep running' : 'Sweep paused'}</h2>
            <p className="quiet">{done} of {total} finished, {money(sweep.cost)} of {money(sweep.costLimit)} used.{sweep.note && ` ${sweep.note}`}</p>
          </div>
          {running
            ? <button disabled={busy} onClick={() => void send('/sweep/pause')}>Pause</button>
            : <button className="main" disabled={busy || !settings.model} onClick={() => void send('/sweep/continue')}>{more > 0 ? `Continue with ${money(more)} more` : 'Continue'}</button>}
          <progress max={total || 1} value={done} aria-label="Runs finished" />
        </>
      ) : (
        <>
          <div className="sweep-text">
            <h2>{n ? `${n} ${n === 1 ? 'flag needs' : 'flags need'} a run` : 'No flag needs a run'}</h2>
            <p className="quiet">
              {n > 0 && `A sweep examines ${n === 1 ? 'it' : 'them'}, ${settings.limits.atOnce} at a time, for up to ${money(settings.limits.sweepCost)}. `}
              {sweep && counts && <>The last sweep used {money(sweep.cost)}. {counts.review > 0 && <a href="#/runs">{counts.review} {counts.review === 1 ? 'diff waits' : 'diffs wait'} for your review</a>}</>}
            </p>
          </div>
          <button className="main" disabled={busy || !settings.model || !n} onClick={() => void send('/sweep')}>Start sweep</button>
        </>
      )}
      {error && <Notice tone="bad" title="That didn’t work">{error}</Notice>}
      {!settings.model && <Notice tone="ask" title="Runs need a model">{settings.modelProblem}</Notice>}
    </section>
  )
}
