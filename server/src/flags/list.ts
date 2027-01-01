import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { UserError } from '../errors.ts'
import type { Config } from '../config.ts'
import type { Age, Flag, FlagList, FlagRecord, Group, Usage } from '../types.ts'
import { gitDates, type GitDate } from './history.ts'
import { readerFor } from './reader.ts'
import { answersFor } from './usage.ts'

export async function listFlags(config: Config, now: Date): Promise<FlagList> {
  const reader = readerFor(config.flagFile)
  const text = await readFile(join(config.target, config.flagFile), 'utf8').catch(() => {
    throw new UserError(`There is no flag file at "${config.flagFile}" in the target. Fix "flagFile" in the config.`)
  })
  const records = reader.read(text, config.fields)
  const code = answersFor(config, records.map((r) => r.name))
  const changed = await gitDates(config, reader, records, now)

  const inFile = new Set(records.map((r) => r.name))
  const missing = code.asked.filter((name) => !inFile.has(name)).sort()
  const noAge: Age = { days: null, source: 'none' }
  const flags = [
    ...records.map((record) => sortFlag(record.name, record, ageOf(record, changed.get(record.name), config.staleDays, now), code.usage.get(record.name)!, missing, config.staleDays)),
    ...missing.map((name) => sortFlag(name, null, noAge, code.usage.get(name)!, missing, config.staleDays)),
  ]
  return {
    target: basename(config.target),
    flagFile: config.flagFile,
    language: code.language,
    staleDays: config.staleDays,
    flags,
    removableUnused: flags.filter((f) => f.group === 'unused' && !f.usage.doubt && f.age.days !== null && f.age.days >= config.staleDays).map((f) => f.name),
  }
}

function ageOf(record: FlagRecord, git: GitDate | undefined, staleDays: number, now: Date): Age {
  const since = (date: Date) => Math.max(0, Math.floor((now.getTime() - date.getTime()) / 86_400_000))
  if (record.changedAt) return { days: since(new Date(record.changedAt)), source: 'file' }
  if (git?.exact) return { days: since(git.date), source: 'git' }
  // "At least 100 days" proves that a flag is old enough. "At least 10 days" proves nothing.
  if (git && since(git.date) >= staleDays) return { days: since(git.date), source: 'at-least' }
  if (record.addedAt) return { days: since(new Date(record.addedAt)), source: 'estimated' }
  return { days: null, source: 'none' }
}

/** The decision table. The first row that matches wins. */
function sortFlag(name: string, record: FlagRecord | null, age: Age, usage: Usage, missing: string[], staleDays: number): Flag {
  const flag = { name, rollout: record?.rollout ?? null, inFile: record !== null, permanent: record?.permanent ?? false, age, usage }
  const as = (group: Group, reason: string): Flag => ({ ...flag, group, reason: usage.kind === 'text' && !flag.permanent ? `${reason}. The name only appears as text in the code.` : `${reason}.` })

  if (flag.permanent) return as('stay', 'This is a kill switch, so it stays')
  if (usage.kind === 'dynamic') return as('run', 'The code may build or look up this name while it runs')
  if (!record) return as('run', 'The code asks for it, but it isn’t in the flag file')

  const days = `${age.source === 'at-least' ? 'at least ' : ''}${age.days} ${age.days === 1 ? 'day' : 'days'}`
  const old = age.days !== null && age.days >= staleDays
  if (usage.kind === 'none') {
    const typo = missing.find((asked) => distance(asked, name) <= 2)
    if (typo) return as('person', `The code never mentions it, but it asks for “${typo}”, which looks like a misspelling of it`)
    if (usage.doubt) return as('unused', `The code never mentions it, but ${usage.doubt}, so it may still be used`)
    if (age.days === null) return as('unused', 'The code never mentions it, and nothing shows how old it is')
    const since = age.source === 'estimated' ? `was added ${days} ago` : `changed only ${days} ago`
    if (!old) return as('unused', `The code never mentions it, but it ${since}, so its code may not be in yet`)
    return as('unused', `The code never mentions it, and ${age.source === 'estimated' ? `it was added ${days} ago` : `it hasn’t changed for ${days}`}`)
  }

  const state = record.rollout === 100 ? 'On for everyone' : record.rollout === 0 ? 'Off for everyone' : null
  if (!state) return as('stay', `On for ${record.rollout}% of users, so the rollout isn’t finished`)
  if (age.days === null) return as('person', `${state}, but nothing shows since when`)
  const since = age.source === 'estimated' ? `${state}, and added ${days} ago` : `${state} for ${days}`
  return old ? as('run', since) : as('stay', `${since}, which is under the ${staleDays} days needed`)
}

/** How many letters must be added, dropped or changed to turn one name into the other. */
export function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]!
}
