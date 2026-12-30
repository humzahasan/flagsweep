import { useState, type FormEvent } from 'react'
import { api, type Run, type Settings } from './api.ts'
import { Notice } from './ui.tsx'

type Props = { run: Run; settings: Settings | null; onDone: () => void }

/** Approve, or reject with a reason. Stays in view while a long diff scrolls. */
export function Review({ run, settings, onDone }: Props) {
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null)
  const [rejecting, setRejecting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function send(action: 'approve' | 'reject', body: object) {
    setBusy(action)
    setError(null)
    try {
      await api(`/runs/${run.id}/${action}`, body)
      onDone()
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(null)
  }

  const reject = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void send('reject', { reason: new FormData(event.currentTarget).get('reason') })
  }

  return (
    <section className="review" aria-label="Your decision">
      {error && <Notice tone="bad" title={rejecting ? 'The diff wasn’t rejected' : 'The diff wasn’t approved'}>{error}</Notice>}
      {rejecting ? (
        <form onSubmit={reject}>
          <label htmlFor="reason">Why do you reject this diff?</label>
          <textarea id="reason" name="reason" required autoFocus onInput={(e) => {
            const box = e.currentTarget
            box.setCustomValidity(box.value.trim() ? '' : 'Say why you reject this diff.')
          }} />
          <div className="buttons">
            <button className="main" disabled={busy !== null}>{busy ? 'Rejecting…' : 'Reject the diff'}</button>
            <button type="button" disabled={busy !== null} onClick={() => { setRejecting(false); setError(null) }}>Cancel</button>
          </div>
        </form>
      ) : (
        <div className="buttons">
          <button className="main" disabled={busy !== null || !settings} onClick={() => void send('approve', {})}>
            {busy ? 'Checking against the newest code…' : settings?.canOpenPullRequests ? 'Approve and open a pull request' : 'Approve and create a branch'}
          </button>
          <button disabled={busy !== null} onClick={() => { setRejecting(true); setError(null) }}>Reject…</button>
          {settings && !settings.canOpenPullRequests && (
            <span className="quiet small">There is no GitHub access, so this makes a local branch and no pull request.</span>
          )}
        </div>
      )}
    </section>
  )
}

/** What came out of the review. */
export function Outcome({ run }: { run: Run }) {
  if (run.state === 'rejected') return <Notice title="You rejected this diff">{run.rejectReason}</Notice>
  if (run.state !== 'pr_open') return null
  return run.prUrl ? (
    <Notice title="Approved">
      The change is in a pull request from <code>{run.branch}</code>. <a href={run.prUrl} target="_blank" rel="noreferrer">Open the pull request</a>
    </Notice>
  ) : (
    <Notice title="Approved">
      The change is on the local branch <code>{run.branch}</code>. No pull request was opened, because FlagSweep has no GitHub access for this repo.
    </Notice>
  )
}
