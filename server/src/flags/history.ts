import { execFile } from 'node:child_process'
import type { Config } from '../config.ts'
import { git, headCommit } from '../git.ts'
import type { FlagRecord } from '../types.ts'
import type { FlagReader } from './reader.ts'

const large = 512 * 1024 * 1024

type Version = { date: Date; rollouts: Map<string, number> }
/** exact is false when the rollout was already the same in the oldest version we can see, so it may be older. */
export type GitDate = { date: Date; exact: boolean }

/** When each entry's rollout last changed, from git. Empty when there is no history of the file. */
export async function gitDates(config: Config, reader: FlagReader, records: FlagRecord[], now: Date): Promise<Map<string, GitDate>> {
  const dates = new Map<string, GitDate>()
  const versions = await history(config, reader)
  if (!versions.length) return dates
  for (const { name, rollout } of records) {
    // Not committed yet, so it changed just now. Calling it old could get a new change removed.
    if (versions[0]!.rollouts.get(name) !== rollout) {
      dates.set(name, { date: now, exact: true })
      continue
    }
    const before = versions.findIndex((v) => v.rollouts.get(name) !== rollout)
    dates.set(name, before > 0 ? { date: versions[before - 1]!.date, exact: true } : { date: versions.at(-1)!.date, exact: false })
  }
  return dates
}

/** Every committed version of the flag file, newest first. */
async function history(config: Config, reader: FlagReader): Promise<Version[]> {
  if (!(await headCommit(config.target))) return [] // not a git repo, no commits yet, or no git
  // First parents only, so versions from side branches don't look like changes back and forth.
  const log = await git(config.target, ['log', '--first-parent', '--no-show-signature', '--format=%H %ct', '--', config.flagFile])
  const commits = log.split('\n').filter(Boolean).map((line) => line.split(' '))
  const texts = await contents(config.target, commits.map(([hash]) => `${hash}:./${config.flagFile}`))

  const versions: Version[] = []
  for (const [i, [, seconds]] of commits.entries()) {
    const text = texts[i]!
    if (text === null) break // deleted here, so anything older is a different file
    try {
      const rollouts = new Map(reader.read(text, config.fields).map((r) => [r.name, r.rollout]))
      versions.push({ date: new Date(Number(seconds) * 1000), rollouts })
    } catch {
      // An old version in another layout, or a broken one, says nothing either way.
    }
  }
  return versions
}

/** Reads many files from git with one process. null for a file that isn't there. */
function contents(cwd: string, objects: string[]): Promise<(string | null)[]> {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['cat-file', '--batch'], { cwd, maxBuffer: large, encoding: 'buffer' }, (error, out) => {
      if (error) return reject(error)
      let at = 0
      resolve(objects.map(() => {
        const end = out.indexOf('\n', at)
        const header = out.toString('utf8', at, end)
        at = end + 1
        if (header.endsWith(' missing')) return null
        const size = Number(header.split(' ')[2])
        const text = out.toString('utf8', at, at + size)
        at += size + 1
        return text
      }))
    })
    child.stdin!.end(objects.map((o) => `${o}\n`).join(''))
  })
}
