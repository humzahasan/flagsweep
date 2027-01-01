import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { UserError } from '../errors.ts'
import type { Config } from '../config.ts'
import type { Age, Flag, FlagList, FlagRecord, Group } from '../types.ts'
import { checkPatterns, conflict, inWords, otherFiles, someFiles, unlistedFiles, type OtherFile } from './files.ts'
import { gitDates, type GitDate } from './history.ts'
import { readerFor } from './reader.ts'
import { answersFor } from './usage.ts'

export async function listFlags(config: Config, now: Date): Promise<FlagList> {
  const reader = readerFor(config.flagFile)
  const text = await readFile(join(config.target, config.flagFile), 'utf8').catch(() => {
    throw new UserError(`There is no flag file at "${config.flagFile}" in the target. Fix "flagFile" in the config.`)
  })
  const records = reader.read(text, config.fields)
  checkPatterns(config)
  const others = otherFiles(config)
  const code = answersFor(config, records.map((r) => r.name))
  const changed = await gitDates(config, reader, records, now)
  const changedElsewhere = await lastChanges(config, others, records, now)

  const inFile = new Set(records.map((r) => r.name))
  const missing = code.asked.filter((name) => !inFile.has(name)).sort()
  const noAge: Age = { days: null, source: 'none' }
  const inOthers = (name: string) => others.flatMap(({ path, records: own }) => own.filter((r) => r.name === name).map((r) => ({ file: path, ...r })))
  const facts = (name: string, record: FlagRecord | null, age: Age): Facts => {
    const same = inOthers(name)
    return {
      name,
      rollout: record?.rollout ?? null,
      inFile: record !== null,
      others: same.map(({ file, rollout }) => ({ file, rollout })),
      permanent: [record, ...same].some((r) => r?.permanent),
      age,
      usage: code.usage.get(name)!,
    }
  }
  const flags = [
    ...records.map((record) => {
      const own = ageOf(record, changed.get(record.name), config.staleDays, now)
      return facts(record.name, record, youngest(own, changedElsewhere.get(record.name)))
    }),
    ...missing.map((name) => facts(name, null, noAge)),
  ].map((flag) => sortFlag(flag, missing, config))
  return {
    target: basename(config.target),
    flagFile: config.flagFile,
    otherFlagFiles: others.map((f) => f.path),
    unlistedFlagFiles: unlistedFiles(config, records),
    language: code.language,
    staleDays: config.staleDays,
    flags,
    removableUnused: flags.filter((f) => f.group === 'unused' && !f.usage.doubt && f.age.days !== null && f.age.days >= config.staleDays).map((f) => f.name),
  }
}

const daysSince = (date: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - date.getTime()) / 86_400_000))

/** A change that is known for certain, or null. */
function knownChange(record: FlagRecord, git: GitDate | undefined, now: Date): Age | null {
  if (record.changedAt) return { days: daysSince(new Date(record.changedAt), now), source: 'file' }
  return git?.exact ? { days: daysSince(git.date, now), source: 'git' } : null
}

function ageOf(record: FlagRecord, git: GitDate | undefined, staleDays: number, now: Date): Age {
  const known = knownChange(record, git, now)
  if (known) return known
  // "At least 100 days" proves that a flag is old enough. "At least 10 days" proves nothing.
  if (git && daysSince(git.date, now) >= staleDays) return { days: daysSince(git.date, now), source: 'at-least' }
  if (record.addedAt) return { days: daysSince(new Date(record.addedAt), now), source: 'estimated' }
  return { days: null, source: 'none' }
}

/** The newest known change of each flag in the other files. A new file that sets a flag to the same value changes nothing. */
async function lastChanges(config: Config, others: OtherFile[], records: FlagRecord[], now: Date): Promise<Map<string, Age>> {
  const rollouts = new Map(records.map((r) => [r.name, r.rollout]))
  const newest = new Map<string, Age>()
  await Promise.all(others.map(async ({ path, records: own }) => {
    // A flag that is set differently stays anyway, so its age doesn't matter.
    const same = own.filter((r) => rollouts.get(r.name) === r.rollout)
    if (!same.length) return
    const changed = await gitDates({ ...config, flagFile: path }, readerFor(path), same, now)
    for (const record of same) {
      const age = knownChange(record, changed.get(record.name), now)
      if (age) newest.set(record.name, youngest(age, newest.get(record.name)))
    }
  }))
  return newest
}

/** A change elsewhere can make a flag younger. It can't say how old a flag without a date is. */
const youngest = (age: Age, other: Age | undefined): Age => (other && age.days !== null && other.days! < age.days ? other : age)

type Facts = Omit<Flag, 'group' | 'reason'>

/** The decision table. The first row that matches wins. */
function sortFlag(flag: Facts, missing: string[], { staleDays, flagFile }: Config): Flag {
  const { name, rollout, age, usage } = flag
  const as = (group: Group, reason: string): Flag => ({ ...flag, group, reason: usage.kind === 'text' && !flag.permanent ? `${reason}. The name only appears as text in the code.` : `${reason}.` })

  if (flag.permanent) return as('stay', 'This is a kill switch, so it stays')
  // Code that nothing mentions can go, whatever the files say.
  const different = usage.kind === 'none' ? null : conflict(flag)
  if (different && rollout === null) return as('stay', `It isn’t in ${flagFile}, but ${someFiles(flag.others.map((o) => o.file))} ${flag.others.length === 1 ? 'has' : 'have'} it`)
  if (different) return as('stay', `${capital(inWords(rollout!))}, but ${different}`)
  if (usage.kind === 'dynamic') return as('run', 'The code may build or look up this name while it runs')
  if (rollout === null) return as('run', 'The code asks for it, but it isn’t in the flag file')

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

  const state = capital(inWords(rollout))
  if (rollout !== 0 && rollout !== 100) return as('stay', `${state}, so the rollout isn’t finished`)
  if (age.days === null) return as('person', `${state}, but nothing shows since when`)
  const since = age.source === 'estimated' ? `${state}, and added ${days} ago` : `${state} for ${days}`
  return old ? as('run', since) : as('stay', `${since}, which is under the ${staleDays} days needed`)
}

const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1)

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
