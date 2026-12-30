import { useEffect, useState } from 'react'
import { api, useApi, type EvalCaseInfo, type EvalReport, type EvalTry, type EvalVersion, type Settings } from './api.ts'
import { money, Notice } from './ui.tsx'
import './evals.css'

const tryNumbers = [1, 2, 3]
const words = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve']
const cases = (n: number) => `${words[n] ?? n} ${n === 1 ? 'case' : 'cases'}`

export function EvalsPage({ settings }: { settings: Settings | null }) {
  const { data, error, reload } = useApi<EvalReport>('/evals')
  const [problem, setProblem] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [picked, setPicked] = useState<{ before?: string; after?: string }>({})

  const running = data?.running ?? false
  useEffect(() => {
    if (!running) return undefined
    const timer = setInterval(() => void reload(), 2000)
    return () => clearInterval(timer)
  }, [running, reload])

  const start = async () => {
    setStarting(true)
    setProblem(null)
    try {
      await api('/evals', {})
    } catch (e) {
      setProblem((e as Error).message)
    }
    await reload()
    setStarting(false)
  }

  if (!data) {
    return (
      <div className="page evals">
        <h1>Evals</h1>
        {error
          ? <Notice tone="bad" title="The eval results could not be loaded">{error} <button className="link" onClick={reload}>Try again</button></Notice>
          : <p className="quiet evals-note">Loading the eval results…</p>}
      </div>
    )
  }

  const { versions, next, stopped } = data
  const after = versions.find((v) => v.agentVersion === picked.after) ?? versions[0]
  const before = versions.find((v) => v.agentVersion === picked.before) ?? versions.find((v) => v !== after)
  const total = data.cases.length * tryNumbers.length
  const done = next ? total - next.runs : 0
  const canStart = next !== null && next.runs > 0 && next.spent < next.costLimit

  return (
    <div className="page evals">
      <header>
        <h1>Evals</h1>
        {(running || canStart || !next) && (
          <button className="main" disabled={!canStart || running || starting} onClick={start}>
            {running ? 'Running…' : done > 0 ? 'Run the missing tries' : 'Run evals'}
          </button>
        )}
      </header>
      <p className="quiet evals-note">
        {data.cases.length} cases on a frozen copy of the sample app, {tryNumbers.length} tries each, scored by code.
        {next && !running && canStart && (
          <> Running them now starts <strong>{next.runs} {next.runs === 1 ? 'run' : 'runs'} with <code>{next.model}</code>, up to {money(next.costLimit - next.spent)}</strong>.</>
        )}
        {next && !running && next.runs === 0 && (
          <> The current version, <code>{next.agentVersion}</code>, has all its tries. Change the prompt or the model to make a new one.</>
        )}
      </p>

      {!next && settings && <Notice tone="ask" title="No model is set up">{settings.modelProblem}</Notice>}
      {problem && problem !== stopped?.reason && <Notice tone="bad" title="The evals did not start">{problem}</Notice>}
      {error && <Notice tone="bad" title="These results may be out of date">{error} <button className="link" onClick={reload}>Try again</button></Notice>}
      {running && next && (
        <div className="evals-progress" role="status">
          <span className="state active">Running</span>
          <span>{done} of {total} tries done, {money(next.spent)} of {money(next.costLimit)} used</span>
          <progress max={total} value={done} aria-label="Tries done" />
        </div>
      )}
      {!running && stopped && next && next.runs > 0 && (
        <Notice
          tone={stopped.by === 'cost' ? 'ask' : 'bad'}
          title={stopped.by === 'cost' ? 'Stopped at the cost limit' : stopped.by === 'provider' ? 'The model provider stopped the evals' : 'The server stopped the evals'}
        >
          {stopped.reason} {next.runs} of {total} tries are still missing.
          {stopped.by !== 'cost' && ' Fix this, then run the missing tries. Finished tries are kept.'}
        </Notice>
      )}

      {!after ? (
        !running && <Notice title="No results yet">Run the evals to see how well the agent does. Run them again after you change the prompt or the model, to compare the two.</Notice>
      ) : (
        <Comparison
          report={data}
          before={before}
          after={after}
          onPick={(side, version) => setPicked({ before: before?.agentVersion, after: after.agentVersion, [side]: version })}
        />
      )}
    </div>
  )
}

type Change = 'worse' | 'better' | 'same' | 'none'
const changes: Record<Change, { label: string; tone: string }> = {
  worse: { label: 'Worse', tone: 'bad' },
  better: { label: 'Better', tone: 'good' },
  same: { label: 'Same', tone: '' },
  none: { label: 'Not compared', tone: '' },
}
const order: Change[] = ['worse', 'better', 'same', 'none']

const triesOf = (version: EvalVersion | undefined, id: string) => version?.tries.filter((t) => t.caseId === id) ?? []
const passed = (tries: EvalTry[]) => tries.filter((t) => t.passed).length

/** The tries that both versions ran. Evals can stop early, and counting the rest would show a change that isn't one. */
function shared(before: EvalTry[], after: EvalTry[]): { before: EvalTry[]; after: EvalTry[] } {
  const inBoth = (one: EvalTry[], other: EvalTry[]) => one.filter((t) => other.some((o) => o.caseId === t.caseId && o.tryNumber === t.tryNumber))
  return { before: inBoth(before, after), after: inBoth(after, before) }
}

function changeOf(before: EvalTry[], after: EvalTry[]): Change {
  const both = shared(before, after)
  if (!both.after.length) return 'none'
  const difference = passed(both.after) - passed(both.before)
  return difference < 0 ? 'worse' : difference > 0 ? 'better' : 'same'
}

function summary(before: EvalVersion | undefined, after: EvalVersion, all: Change[]): string {
  const ran = after.tries.length
  if (!ran) return 'No try of this version has finished yet.'
  const count = (n: number) => `${n} ${n === 1 ? 'try' : 'tries'}`
  const both = shared(before?.tries ?? [], after.tries)
  const compared = both.after.length
  if (!compared) return `${passed(after.tries)} of ${count(ran)} passed.`
  const now = passed(both.after)
  const then = passed(both.before)
  const against = now > then ? `up from ${then}` : now < then ? `down from ${then}` : 'the same as before'
  const head = compared === ran && compared === before!.tries.length ? `${now} of ${count(ran)} passed` : `Of the ${count(compared)} that both versions ran, ${now} passed`
  const worse = all.filter((c) => c === 'worse').length
  const better = all.filter((c) => c === 'better').length
  const moved = worse && better ? `${cases(worse)} got worse and ${cases(better).toLowerCase()} got better.`
    : worse ? `${cases(worse)} got worse.`
    : better ? `No case got worse, and ${cases(better).toLowerCase()} got better.`
    : 'No case got worse.'
  return `${head}, ${against}. ${moved}`
}

type ComparisonProps = {
  report: EvalReport
  before: EvalVersion | undefined
  after: EvalVersion
  onPick: (side: 'before' | 'after', agentVersion: string) => void
}

function Comparison({ report, before, after, onPick }: ComparisonProps) {
  const rows = report.cases
    .map((info) => {
      const sides = { before: triesOf(before, info.id), after: triesOf(after, info.id) }
      return { info, ...sides, change: changeOf(sides.before, sides.after) }
    })
    .sort((a, b) => order.indexOf(a.change) - order.indexOf(b.change))
  const sides = before ? (['before', 'after'] as const) : (['after'] as const)
  const versions = { before, after }

  return (
    <>
      <p className="evals-summary">{summary(before, after, rows.map((r) => r.change))}</p>
      {!before && !report.running && <p className="quiet small">There is only one version so far. Change the prompt or the model, then run the evals again to compare.</p>}

      <div className="evals-versions">
        {sides.map((side) => {
          const version = versions[side]!
          return (
            <div key={side}>
              <label htmlFor={`evals-${side}`}>{before ? (side === 'before' ? 'Before' : 'After') : 'Version'}</label>
              {report.versions.length > 1 ? (
                <select id={`evals-${side}`} value={version.agentVersion} onChange={(e) => onPick(side, e.target.value)}>
                  {report.versions.map((v) => <option key={v.agentVersion} value={v.agentVersion}>{v.agentVersion} · {v.model}</option>)}
                </select>
              ) : (
                <code id={`evals-${side}`}>{version.agentVersion} · {version.model}</code>
              )}
              <span className="quiet small">
                {money(version.cost)} · {new Date(version.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                {!version.complete && ` · ${version.tries.length} of ${report.cases.length * tryNumbers.length} tries`}
              </span>
            </div>
          )
        })}
      </div>

      <table>
        <thead>
          <tr>
            <th scope="col">Situation</th>
            <th scope="col">Case</th>
            {sides.map((side) => <th scope="col" key={side}>{before ? (side === 'before' ? 'Before' : 'After') : 'Tries'}</th>)}
            {before && <th scope="col">Change</th>}
          </tr>
        </thead>
        {rows.map((row) => <Case key={row.info.id} {...row} sides={sides} running={report.running && after.agentVersion === report.next?.agentVersion} />)}
      </table>
    </>
  )
}

type CaseProps = {
  info: EvalCaseInfo
  before: EvalTry[]
  after: EvalTry[]
  change: Change
  sides: readonly ('before' | 'after')[]
  running: boolean
}

function Case({ info, sides, change, running, ...tries }: CaseProps) {
  const compared = sides.length > 1
  const sometimes = passed(tries.after) > 0 && passed(tries.after) < tries.after.length
  const failed = sides.flatMap((side) => tries[side].filter((t) => !t.passed).map((t) => ({ side, ...t })))
  return (
    <tbody className={`evals-case ${compared ? change : ''}`}>
      <tr>
        <td className="evals-situation">{info.situation}</td>
        <th scope="row">
          <code>{info.id}</code>
          <span className="quiet small">{info.title} · {info.level}</span>
          {sometimes && <span className="tag ask">Passes only sometimes</span>}
        </th>
        {sides.map((side) => (
          <td key={side} className="evals-tries" data-side={compared ? (side === 'before' ? 'Before' : 'After') : 'Tries'}>
            <Marks tries={tries[side]} running={running && side === 'after'} />
          </td>
        ))}
        {compared && <td className="evals-change"><span className={`tag ${changes[change].tone}`}>{changes[change].label}</span></td>}
      </tr>
      {failed.length > 0 && (
        <tr className="evals-why">
          <td colSpan={compared ? 5 : 3}>
            <details>
              <summary>What failed in {failed.length} {failed.length === 1 ? 'try' : 'tries'}<span className="sr-only"> of {info.id}</span></summary>
              <ul>
                {failed.map((t) => (
                  <li key={t.runId}>
                    <a href={`#/runs/${t.runId}`}>{compared && `${t.side === 'before' ? 'Before' : 'After'}, `}try {t.tryNumber}</a>
                    <dl>
                      {t.checks.filter((c) => !c.ok).map((c) => <div key={c.name}><dt>{c.name}</dt><dd>{c.detail}</dd></div>)}
                    </dl>
                  </li>
                ))}
              </ul>
            </details>
          </td>
        </tr>
      )}
    </tbody>
  )
}

/** One mark for each try. The shape says how it went, so colour is only extra. */
function Marks({ tries, running }: { tries: EvalTry[]; running: boolean }) {
  return (
    <>
      <span className="evals-marks">
        {tryNumbers.map((tryNumber) => {
          const t = tries.find((each) => each.tryNumber === tryNumber)
          if (!t) {
            const label = `Try ${tryNumber}: ${running ? 'not finished' : 'not run'}`
            return <span key={tryNumber} className="evals-mark missing" title={label}><span aria-hidden="true">–</span><span className="sr-only">{label}</span></span>
          }
          const label = `Try ${tryNumber}: ${t.passed ? 'passed' : 'failed'}. Open its run`
          return (
            <a key={tryNumber} className={`evals-mark ${t.passed ? 'good' : 'bad'}`} href={`#/runs/${t.runId}`} aria-label={label} title={label}>
              <svg viewBox="0 0 12 12" aria-hidden="true"><path d={t.passed ? 'M2 6.5 4.8 9.2 10 3' : 'M3 3l6 6M9 3 3 9'} /></svg>
            </a>
          )
        })}
      </span>
      <span className="quiet small">{tries.length ? `${passed(tries)} of ${tries.length}` : ''}</span>
    </>
  )
}
