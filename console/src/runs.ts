import { useCallback, useRef, useState } from 'react'
import { api, useApi, useLive, type Run, type RunDetail, type RunEvent } from './api.ts'

export const isOpen = (run: Run) => ['queued', 'running', 'review'].includes(run.state)

/** Starts a run and opens it. */
export async function startRun(path: '/runs' | '/runs/unused', body: object): Promise<void> {
  const run = await api<Run>(path, body)
  location.hash = `#/runs/${run.id}`
}

/** Every run, newest first, kept up to date by the live stream. */
export function useRuns() {
  const [runs, setRuns] = useState<Run[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  // A live message can arrive while the list is loading, and it is newer than the list.
  const newer = useRef(new Map<string, Run>())
  const load = useCallback(async () => {
    newer.current = new Map()
    try {
      const loaded = await api<Run[]>('/runs')
      const known = new Set(loaded.map((r) => r.id))
      const added = [...newer.current.values()].filter((r) => !known.has(r.id))
      setRuns([...added.reverse(), ...loaded.map((r) => newer.current.get(r.id) ?? r)])
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])
  useLive({
    onOpen: load,
    onMessage: ({ run }) => {
      newer.current.set(run.id, run)
      setRuns((old) => old && (old.some((r) => r.id === run.id) ? old.map((r) => (r.id === run.id ? run : r)) : [run, ...old]))
    },
  })
  return { runs, error, reload: load }
}

/** One run with its events and its diff. */
export function useRun(id: string) {
  const { data, error, reload } = useApi<RunDetail>(`/runs/${id}`)
  const [live, setLive] = useState<{ id: string; events: RunEvent[]; run: Run | null }>({ id, events: [], run: null })
  const mine = live.id === id ? live : { id, events: [], run: null }
  useLive({
    onOpen: reload,
    onMessage: ({ event, run }) => {
      if (event.runId !== id) return
      setLive((old) => ({ id, run, events: [...(old.id === id ? old.events : []), event] }))
      // Only a state change can bring a diff, and live messages leave the diff out.
      if (event.kind === 'state') void reload()
    },
  })
  if (!data) return { run: null, events: [], error, reload }
  const last = data.events.at(-1)?.id ?? 0
  const added = mine.events.filter((e, i, all) => e.id > last && all.findIndex((x) => x.id === e.id) === i)
  const run = added.length && mine.run ? { ...mine.run, diff: data.run.diff } : data.run
  return { run, events: [...data.events, ...added], error, reload }
}
