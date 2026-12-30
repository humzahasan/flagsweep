import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Config } from '../config.ts'
import type { FlagRecord } from '../types.ts'
import type { FlagReader } from './reader.ts'

const run = promisify(execFile)
const large = 512 * 1024 * 1024

type Version = { date: Date; rollouts: Map<string, number> }

/**
 * When each entry's rollout last changed, from git. An entry is left out when git can't tell:
 * no repo, or it had the same rollout in the oldest version we can see (an import or a shallow clone).
 */
export async function gitDates(config: Config, reader: FlagReader, records: FlagRecord[], now: Date): Promise<Map<string, Date>> {
  const dates = new Map<string, Date>()
  const versions = await history(config, reader)
  if (!versions.length) return dates
  for (const { name, rollout } of records) {
    // Not committed yet, so it changed just now. Calling it old could get a new change removed.
    if (versions[0]!.rollouts.get(name) !== rollout) {
      dates.set(name, now)
      continue
    }
    const before = versions.findIndex((v) => v.rollouts.get(name) !== rollout)
    if (before > 0) dates.set(name, versions[before - 1]!.date)
  }
  return dates
}

/** Every committed version of the flag file, newest first. */
async function history(config: Config, reader: FlagReader): Promise<Version[]> {
  const git = async (args: string[]) => (await run('git', args, { cwd: config.target, maxBuffer: large })).stdout
  try {
    await git(['rev-parse', '--verify', '-q', 'HEAD'])
  } catch {
    return [] // not a git repo, no commits yet, or no git
  }
  // First parents only, so versions from side branches don't look like changes back and forth.
  const log = await git(['log', '--first-parent', '--no-show-signature', '--format=%H %ct', '--', config.flagFile])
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
