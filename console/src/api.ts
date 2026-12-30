import { useCallback, useEffect, useRef, useState } from 'react'
import type { LiveMessage } from '../../server/src/types.ts'

export type * from '../../server/src/types.ts'

export async function api<T>(path: string, body?: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api${path}`, body === undefined ? {} : {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error("The server isn't answering. Check that it's running, then try again.")
  }
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new Error(data?.error ?? `The server answered with an error (${response.status})`)
  return data as T
}

/** Loads a path, and loads it again whenever the path changes or reload() is called. */
export function useApi<T>(path: string | null) {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string | null }>({ path, data: null, error: null })
  const latest = useRef(0)
  const reload = useCallback(async () => {
    if (path === null) return
    const mine = ++latest.current
    try {
      const data = await api<T>(path)
      if (mine === latest.current) setState({ path, data, error: null })
    } catch (error) {
      if (mine === latest.current) setState((s) => ({ path, data: s.path === path ? s.data : null, error: (error as Error).message }))
    }
  }, [path])
  useEffect(() => void reload(), [reload])
  const fresh = state.path === path
  return { data: fresh ? state.data : null, error: fresh ? state.error : null, reload }
}

type Listener = { onMessage: (message: LiveMessage) => void; onOpen?: () => void }
const listeners = new Set<Listener>()
let source: EventSource | null = null
let retry: ReturnType<typeof setTimeout> | undefined

function connect() {
  source = new EventSource('/api/live')
  source.onopen = () => listeners.forEach((each) => each.onOpen?.())
  source.onmessage = (e) => {
    const message = JSON.parse(e.data) as LiveMessage
    listeners.forEach((each) => each.onMessage(message))
  }
  // The browser reconnects by itself, but gives up for good when it gets an error page, such as while the server restarts.
  source.onerror = () => {
    if (source?.readyState === EventSource.CLOSED) retry = setTimeout(connect, 2000)
  }
}

/**
 * Every live event from the server. The browser reconnects by itself and asks for what it missed.
 * onOpen runs once the stream is open, which is the time to load the starting state.
 */
export function useLive(listener: Listener) {
  const current = useRef(listener)
  useEffect(() => {
    current.current = listener
  })
  useEffect(() => {
    const mine: Listener = {
      onMessage: (message) => current.current.onMessage(message),
      onOpen: () => current.current.onOpen?.(),
    }
    listeners.add(mine)
    if (source?.readyState === EventSource.OPEN) mine.onOpen!()
    if (!source) connect()
    return () => {
      listeners.delete(mine)
      if (listeners.size === 0) {
        clearTimeout(retry)
        source?.close()
        source = null
      }
    }
  }, [])
}

/** The part of the address after "#/", split on "/". */
export function useRoute(): string[] {
  const read = () => location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent)
  const [route, setRoute] = useState(read)
  useEffect(() => {
    const change = () => setRoute(read())
    addEventListener('hashchange', change)
    return () => removeEventListener('hashchange', change)
  }, [])
  return route
}
