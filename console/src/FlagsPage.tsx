import { Fragment, useState, type ReactNode } from 'react'
import { useApi, type Flag, type FlagList, type Group, type Settings, type Site } from './api.ts'
import { AgeText, Notice, rolloutText } from './ui.tsx'
import './flags.css'

const groups: { id: Group; label: string }[] = [
  { id: 'run', label: 'Ready for a run' },
  { id: 'unused', label: 'Unused' },
  { id: 'person', label: 'Needs a person' },
  { id: 'stay', label: 'Staying' },
]
const groupLabel = Object.fromEntries(groups.map((g) => [g.id, g.label])) as Record<Group, string>

export function FlagsPage(_props: { settings: Settings | null }) {
  const { data, error, reload } = useApi<FlagList>('/flags')
  return (
    <div className="page flags">
      <header>
        <div>
          <h1>Flags</h1>
          {data && <p className="quiet small">Target <code>{data.target}</code>, flag file <code>{data.flagFile}</code></p>}
        </div>
        <div className="flag-actions" />
      </header>
      {error && (
        <Notice tone="bad" title="The flags couldn’t be read">
          <p>{error}</p>
          <button onClick={() => void reload()}>Try again</button>
        </Notice>
      )}
      {data ? <Flags list={data} /> : !error && <p className="quiet flags-loading" role="status">Reading the flag file and the code…</p>}
    </div>
  )
}

function Flags({ list }: { list: FlagList }) {
  const [group, setGroup] = useState<Group | null>(null)
  const [search, setSearch] = useState('')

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

  return (
    <>
      <p className="flags-summary">{summary(list, count)}</p>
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
            <tr><th>Flag</th><th>Rollout</th><th>Age</th><th>Why</th><th>Used in</th></tr>
          </thead>
          <tbody>
            {shown.map((flag) => <FlagRow key={flag.name} flag={flag} showGroup={!group} />)}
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

function summary(list: FlagList, count: (id: Group) => number) {
  const are = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  const total = are(list.flags.length, 'flag', 'flags')
  const old = list.removableUnused.length
  return `${total}: ${count('run')} ready for a run, ${count('unused')} unused, ${are(count('person'), 'needs', 'need')} a person and ${are(count('stay'), 'is', 'are')} staying.`
    + (old ? ` ${are(old, 'unused entry is', 'unused entries are')} ${list.staleDays} or more days old, so ${old === 1 ? 'it' : 'they'} can be removed.` : '')
}

export function FlagRow({ flag, showGroup, actions }: { flag: Flag; showGroup: boolean; actions?: (flag: Flag) => ReactNode }) {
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
      {actions && <td className="flag-row-actions">{actions(flag)}</td>}
    </tr>
  )
}

const how: Record<Site['how'], string> = { call: '', pattern: 'at runtime', text: 'as text' }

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
