import { Fragment, useState, type ReactNode } from 'react'
import { useApi, type Flag, type FlagsView, type Group, type Run, type Settings, type Site } from './api.ts'
import { isOpen, startRun } from './runs.ts'
import { Sweep } from './Sweep.tsx'
import { AgeText, Notice, rolloutText, StateBadge } from './ui.tsx'
import './flags.css'

const groups: { id: Group; label: string }[] = [
  { id: 'run', label: 'Ready for a run' },
  { id: 'unused', label: 'Unused' },
  { id: 'person', label: 'Needs a person' },
  { id: 'stay', label: 'Staying' },
]
const groupLabel = Object.fromEntries(groups.map((g) => [g.id, g.label])) as Record<Group, string>

type Props = { settings: Settings | null; runs: Run[] | null }

export function FlagsPage({ settings, runs }: Props) {
  const { data, error, reload } = useApi<FlagsView>('/flags')
  return (
    <div className="page flags">
      <header>
        <div>
          <h1>Flags</h1>
          {data && <p className="quiet small">Target <code>{data.target}</code>, flag file <code>{data.flagFile}</code>{data.otherFlagFiles.length > 0 && ` and ${data.otherFlagFiles.length} more`}</p>}
        </div>
      </header>
      {error && (
        <Notice tone="bad" title="The flags couldn’t be read">
          <p>{error}</p>
          <button onClick={() => void reload()}>Try again</button>
        </Notice>
      )}
      {data && data.unlistedFlagFiles.length > 0 && (
        <Notice tone="ask" title="Other files list the same flags">
          <p>
            <code>{data.unlistedFlagFiles[0]}</code>
            {data.unlistedFlagFiles.length > 1 && ` and ${data.unlistedFlagFiles.length - 1} more`} may set them differently, and FlagSweep doesn’t check that yet. Add “otherFlagFiles” to the config.
          </p>
        </Notice>
      )}
      {data && settings && <Sweep list={data} settings={settings} reloadFlags={reload} />}
      {data ? <Flags list={data} settings={settings} runs={runs} /> : !error && <p className="quiet flags-loading" role="status">Reading the flag file and the code…</p>}
    </div>
  )
}

function Flags({ list, settings, runs }: Props & { list: FlagsView }) {
  const [group, setGroup] = useState<Group | null>(null)
  const [search, setSearch] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  const start = (...run: Parameters<typeof startRun>) => {
    setProblem(null)
    return startRun(...run).catch((e: Error) => setProblem(e.message))
  }

  if (!list.flags.length) {
    return (
      <Notice title="No flags yet">
        <code>{list.flagFile}</code> has no entries and the code doesn’t ask for any. If that’s wrong, check “flagFile” and “source” in the config.
      </Notice>
    )
  }

  const count = (id: Group) => list.flags.filter((f) => f.group === id).length
  const words = search.trim().toLowerCase()
  const order = (flag: Flag) => groups.findIndex((g) => g.id === flag.group)
  const shown = list.flags
    .filter((f) => (!group || f.group === group) && [f.name, f.reason, ...f.usage.sites.map((s) => s.file)].some((text) => text.toLowerCase().includes(words)))
    .sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name))

  // The list is newest first, so the first run found for a flag is its latest.
  const latest = (match: (run: Run) => boolean) => runs?.find(match)
  const unusedRun = latest((r) => r.kind === 'unused' && isOpen(r))
  const old = list.removableUnused.length
  const actions = (flag: Flag) => {
    const run = latest((r) => r.kind === 'agent' && r.flag === flag.name)
    return (
      <>
        {run && <a href={`#/runs/${run.id}`} aria-label={`Open the latest run for ${flag.name}`}><StateBadge state={run.state} /></a>}
        {!(run && isOpen(run)) && (
          <button className="link small" disabled={!settings?.model} onClick={() => void start('/runs', { flag: flag.name })}
            aria-label={`${run ? 'Run again' : 'Start run'} for ${flag.name}`}>
            {run ? 'Run again' : 'Start run'}
          </button>
        )}
      </>
    )
  }

  return (
    <>
      <p className="flags-summary">{summary(list, count)}</p>
      {problem && <Notice tone="bad" title="The run didn’t start">{problem}</Notice>}
      {old > 0 && (
        <p className="flags-unused">
          {unusedRun
            ? <a href={`#/runs/${unusedRun.id}`}>Open the diff that removes {unusedRun.flag}</a>
            : <button onClick={() => void start('/runs/unused', {})}>Prepare one diff that removes {old === 1 ? 'the old unused entry' : `all ${old} old unused entries`}</button>}
        </p>
      )}
      <div className="flags-tools">
        <div className="flags-filters" role="group" aria-label="Show">
          {[{ id: null, label: 'All' }, ...groups].map((g) => (
            <button key={g.label} aria-pressed={group === g.id} onClick={() => setGroup(g.id)}>
              {g.label} <span>{g.id ? count(g.id) : list.flags.length}</span>
            </button>
          ))}
        </div>
        <input type="search" aria-label="Search flags" placeholder="Search name, reason or file" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {shown.length ? (
        <table>
          <thead>
            <tr><th>Flag</th><th>Rollout</th><th>Age</th><th>Why</th><th>Used in</th><th>Run</th></tr>
          </thead>
          <tbody>
            {shown.map((flag) => <FlagRow key={flag.name} flag={flag} showGroup={!group} actions={actions} />)}
          </tbody>
        </table>
      ) : (
        <Notice title={words ? `No flags match “${search.trim()}”` : 'No flags in this group'}>
          <button className="link" onClick={() => { setSearch(''); setGroup(null) }}>Show all flags</button>
        </Notice>
      )}
    </>
  )
}

function summary(list: FlagsView, count: (id: Group) => number) {
  const are = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  const total = are(list.flags.length, 'flag', 'flags')
  return `${total}: ${count('run')} ready for a run, ${count('unused')} unused, ${are(count('person'), 'needs', 'need')} a person and ${are(count('stay'), 'is', 'are')} staying.`
}

function FlagRow({ flag, showGroup, actions }: { flag: Flag; showGroup: boolean; actions: (flag: Flag) => ReactNode }) {
  return (
    <tr>
      <td className="flag-name">
        <code>{flag.name}</code>
        {showGroup && <span className={flag.group === 'person' ? 'flag-group needs-person' : 'flag-group'}>{groupLabel[flag.group]}</span>}
      </td>
      <td className="flag-rollout">{rolloutText(flag.rollout)}</td>
      <td className="flag-age"><AgeText age={flag.age} /></td>
      <td className="flag-reason">{flag.reason}</td>
      <td className="flag-sites"><Sites sites={flag.usage.sites} /></td>
      <td className="flag-row-actions">{actions(flag)}</td>
    </tr>
  )
}

const how: Record<Site['how'], string> = { call: '', pattern: 'at runtime', string: 'as a string', text: 'as text' }

function Sites({ sites }: { sites: Site[] }) {
  const [open, setOpen] = useState(false)
  if (!sites.length) return <span className="quiet">Not used</span>
  const place = (site: Site) => (
    <>
      {/* A long path wraps at a folder, not in the middle of a name. */}
      <code>{site.file.split('/').map((part, i) => <Fragment key={i}>{i > 0 && <>/<wbr /></>}{part}</Fragment>)}:{site.line}</code>
      {how[site.how] && <span className="quiet"> {how[site.how]}</span>}
    </>
  )
  return (
    <>
      {open ? (
        <ul>
          {sites.map((site) => (
            <li key={`${site.file}:${site.line}`}>
              {place(site)}
              <code className="flag-line">{site.text}</code>
            </li>
          ))}
        </ul>
      ) : <div title={sites[0]!.text}>{place(sites[0]!)}</div>}
      <button className="link small" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Show less' : sites.length === 1 ? 'Show the line' : `Show all ${sites.length} places`}
      </button>
    </>
  )
}
