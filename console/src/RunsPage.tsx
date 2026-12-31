import { useState } from 'react'
import type { Run, Settings } from './api.ts'
import { Diff } from './Diff.tsx'
import { Outcome, Review } from './Review.tsx'
import { startRun, useRun } from './runs.ts'
import { Timeline } from './Timeline.tsx'
import { AgeText, decisionLabel, money, Notice, rolloutText, StateBadge } from './ui.tsx'
import './runs.css'

const groups: { title: string; states: Run['state'][] }[] = [
  { title: 'Needs you', states: ['review', 'handed'] },
  { title: 'Working', states: ['running', 'queued'] },
  { title: 'Done', states: ['approved', 'left', 'rejected'] },
]

type Props = { id: string | null; runs: Run[] | null; error: string | null; reload: () => void; settings: Settings | null }

export function RunsPage({ id, runs, error, reload, settings }: Props) {
  return (
    <div className={`split ${id ? 'has-detail' : ''}`}>
      <nav className="run-list" aria-label="Runs">
        {error && !runs ? (
          <Notice tone="bad" title="The runs could not be loaded">{error} <button className="link" onClick={reload}>Try again</button></Notice>
        ) : !runs ? (
          <p className="quiet pad">Loading runs…</p>
        ) : !runs.length ? (
          <p className="quiet pad">No runs yet. Pick a flag on the <a href="#/flags">Flags page</a> to start one.</p>
        ) : (
          groups.map(({ title, states }) => {
            const mine = runs.filter((r) => states.includes(r.state))
            // Diffs come before hand-overs, and working runs before the queue, which is in the order it will start.
            const first = title === 'Working' ? 'running' : 'review'
            if (title === 'Working') mine.reverse()
            mine.sort((a, b) => Number(b.state === first) - Number(a.state === first))
            return mine.length > 0 && (
              <section key={title}>
                <h2>{title} <span className="quiet">{mine.length}</span></h2>
                <ul>{mine.map((run) => <Item key={run.id} run={run} open={run.id === id} />)}</ul>
              </section>
            )
          })
        )}
      </nav>
      <div className="run-detail">
        {id ? <Detail key={id} id={id} settings={settings} /> : runs && runs.length > 0 && <p className="quiet pad">Pick a run to see its steps and its diff.</p>}
      </div>
    </div>
  )
}

function Item({ run, open }: { run: Run; open: boolean }) {
  return (
    <li>
      <a href={`#/runs/${run.id}`} aria-current={open ? 'true' : undefined}>
        <code>{run.flag}</code>
        <StateBadge state={run.state} />
        <span className="quiet small">{summary(run)}</span>
      </a>
    </li>
  )
}

function summary(run: Run) {
  if (run.state === 'queued') return 'Waiting to start'
  if (run.state === 'running') return run.kind === 'unused' ? 'Checking the code' : `Step ${run.steps + 1}`
  if (run.state === 'left' || run.state === 'handed') return run.reason
  return run.decision && decisionLabel[run.decision]
}

function Detail({ id, settings }: { id: string; settings: Settings | null }) {
  const { run, events, error, reload } = useRun(id)
  if (!run) {
    return error
      ? <Notice tone="bad" title="This run could not be loaded">{error} <button className="link" onClick={reload}>Try again</button></Notice>
      : <p className="quiet pad">Loading the run…</p>
  }
  const isEval = run.kind === 'eval'
  const removal = run.decision === 'keep_on' || run.decision === 'keep_off' || run.decision === 'remove_unused'
  return (
    <article>
      <a className={isEval ? 'back always' : 'back'} href={isEval ? '#/evals' : '#/runs'}>← {isEval ? 'Evals' : 'All runs'}</a>
      <header>
        <h1><code>{run.flag}</code></h1>
        {isEval ? <span className="tag">Eval try</span> : <StateBadge state={run.state} />}
      </header>
      {isEval && <p className="quiet">This ran on the frozen copy of the sample app. It is only scored, so there is nothing to approve.</p>}
      <dl className="facts">
        {run.kind === 'agent' && <><div><dt>Rollout</dt><dd>{rolloutText(run.rollout)}</dd></div>
        <div><dt>Age</dt><dd><AgeText age={run.age} />{run.age?.source === 'estimated' && <span className="quiet small"> from the date it was added</span>}</dd></div></>}
        {run.model && <div><dt>Model</dt><dd><code>{run.model}</code></dd></div>}
        {run.agentVersion && <div><dt>Agent version</dt><dd><code>{run.agentVersion}</code></dd></div>}
        {run.model && <div><dt>Used</dt><dd>{run.steps} {run.steps === 1 ? 'step' : 'steps'}, {money(run.cost)}</dd></div>}
      </dl>
      {run.decision && (
        <section className="decision">
          <h2>{!run.stopped ? decisionLabel[run.decision] : isEval ? 'Stopped before a decision' : 'Stopped, and handed over to you'}</h2>
          <p>{run.reason}</p>
          {run.stopped && run.kind === 'agent' && <RunAgain flag={run.flag} disabled={!settings?.model} />}
        </section>
      )}
      <Outcome run={run} />
      {removal && run.check && <Check check={run.check} />}
      {run.diff && <Diff diff={run.diff} />}
      <details className="steps" open={!run.diff}>
        <summary><h2>Steps</h2></summary>
        <Timeline run={run} events={events} />
      </details>
      {run.state === 'review' && !isEval && <Review run={run} settings={settings} onDone={reload} />}
    </article>
  )
}

function RunAgain({ flag, disabled }: { flag: string; disabled: boolean }) {
  const [error, setError] = useState<string | null>(null)
  return (
    <>
      {error && <Notice tone="bad" title="The run didn’t start">{error}</Notice>}
      <button disabled={disabled} onClick={() => void startRun('/runs', { flag }).catch((e: Error) => setError(e.message))}>Run again</button>
    </>
  )
}

function Check({ check }: { check: NonNullable<Run['check']> }) {
  return (
    <p className="check">
      <span className={`tag ${check.ok ? 'good' : 'bad'}`}>{check.ok ? 'Code check passed' : 'Code check failed'}</span>
      {check.language === 'javascript' && (
        <span className="quiet"> This is a lighter check, because JavaScript has no types. It finds missing names, imports and props, but not every mistake.</span>
      )}
    </p>
  )
}
