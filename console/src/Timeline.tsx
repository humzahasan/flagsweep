import type { Run, RunEvent } from './api.ts'
import { stateLabel } from './ui.tsx'

const toolLabels: Record<string, string> = {
  list_flags: 'Looked up the flag',
  search_code: 'Searched the code',
  read_file: 'Read a file',
  propose_change: 'Edited the copy',
  run_typecheck: 'Checked the code',
  finish: 'Finished',
  remove_entries: 'Removed the entries',
}

/** The one detail that tells two calls of the same tool apart. */
function hint(event: RunEvent): string {
  const input = (event.input ?? {}) as Record<string, unknown>
  if (event.name === 'propose_change') {
    const edits = Array.isArray(input.edits) ? (input.edits as { path?: string }[]) : []
    return [...new Set(edits.map((e) => e.path))].join(', ')
  }
  return String(input.name ?? input.text ?? input.path ?? input.decision ?? '')
}

const show = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2))
const time = (ms: number | null) => (ms === null ? '' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`)

/** Each tool call as one row, with the model call that chose it folded into the row above. */
export function Timeline({ run, events }: { run: Run; events: RunEvent[] }) {
  const working = run.state === 'running'
  return (
    <ol className="timeline">
      {events.map((event) => <Row key={event.id} event={event} />)}
      {working && <li className="waiting"><span className="state active">Working on step {run.steps + 1}</span></li>}
    </ol>
  )
}

function Row({ event }: { event: RunEvent }) {
  if (event.kind === 'state' || event.kind === 'review') {
    const label = event.kind === 'state' ? stateLabel(event.name as Run['state']) : event.name
    return (
      <li className="moment">
        <span>{label}</span>
        <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString()}</time>
      </li>
    )
  }
  if (event.kind === 'model') {
    const { text } = (event.output ?? {}) as { text?: string }
    return (
      <li className="thought">
        {event.error ? <p className="wrong">{event.error}</p> : text ? <p>{text}</p> : null}
        <p className="quiet small">
          <code>{event.name}</code> · {time(event.latencyMs)}
          {event.tokensIn !== null && ` · ${event.tokensIn.toLocaleString()} tokens in, ${event.tokensOut?.toLocaleString()} out`}
        </p>
      </li>
    )
  }
  const refused = event.kind === 'refusal'
  const body = refused ? (event.output as { message: string }).message : (event.error ?? show(event.output))
  return (
    <li className="step">
      <details>
        <summary>
          <span className="number">{event.step}</span>
          <span className="what">
            {toolLabels[event.name] ?? event.name} <code>{hint(event)}</code>
            {refused && <span className="tag ask">Refused by the server</span>}
            {event.error && <span className="tag bad">Error</span>}
          </span>
          <span className="quiet small">{time(event.latencyMs)}</span>
        </summary>
        <div className="io">
          <h4>{event.name} was called with</h4>
          <pre tabIndex={0}>{show(event.input ?? {})}</pre>
          <h4>It answered</h4>
          <pre tabIndex={0}>{body}</pre>
        </div>
      </details>
    </li>
  )
}
