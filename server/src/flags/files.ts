import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import type { Config } from '../config.ts'
import { UserError } from '../errors.ts'
import type { Flag, FlagRecord } from '../types.ts'
import { NoFlags, readerFor } from './reader.ts'

export type OtherFile = { path: string; records: FlagRecord[] }

/** The flag files besides the main one, with their entries. A file that only fits a pattern and has no flags is left out. */
export function otherFiles(config: Config): OtherFile[] {
  const found = new Map<string, OtherFile>()
  for (const pattern of config.otherFlagFiles ?? []) {
    for (const path of expand(config.target, pattern)) {
      if (path === config.flagFile || found.has(path)) continue
      try {
        found.set(path, { path, records: read(config, path) })
      } catch (error) {
        if (error instanceof NoFlags && pattern.includes('*')) continue
        throw error instanceof UserError ? new UserError(`${path}: ${error.message}`) : error
      }
    }
  }
  return [...found.values()].sort((a, b) => (a.path < b.path ? -1 : 1))
}

export const flagFiles = (config: Config): string[] => [config.flagFile, ...otherFiles(config).map((f) => f.path)]

/** A setting that finds nothing would leave those files unread without anyone noticing. */
export function checkPatterns(config: Config): void {
  for (const pattern of config.otherFlagFiles ?? []) {
    if (!expand(config.target, pattern).some((path) => path !== config.flagFile)) {
      throw new UserError(`No other file in the target fits "${pattern}". Fix "otherFlagFiles" in the config.`)
    }
  }
}

/** Files next to the flag file that list some of the same flags, when the config says nothing about other files. */
export function unlistedFiles(config: Config, records: FlagRecord[]): string[] {
  if (config.otherFlagFiles) return []
  const names = new Set(records.map((r) => r.name))
  return expand(config.target, join(dirname(config.flagFile), `*${extname(config.flagFile)}`)).filter((path) => {
    try {
      return path !== config.flagFile && read(config, path).some((r) => names.has(r.name))
    } catch {
      return false // not a flag file
    }
  })
}

const read = (config: Config, path: string) => readerFor(path).read(readFileSync(join(config.target, path), 'utf8'), config.fields)

/** The files that fit a path in which * stands for any part of a name. */
function expand(target: string, pattern: string): string[] {
  const inside = (folder: string) => (statSync(join(target, folder), { throwIfNoEntry: false })?.isDirectory() ? readdirSync(join(target, folder)) : [])
  let found = ['']
  for (const part of pattern.split('/')) {
    const fits = new RegExp(`^${part.split('*').map((text) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)
    const names = (folder: string) => (part.includes('*') ? inside(folder).filter((name) => fits.test(name) && name !== 'node_modules' && name !== '.git').sort() : [part])
    found = found.flatMap((folder) => names(folder).map((name) => (folder ? `${folder}/${name}` : name)))
  }
  return found.filter((path) => existsSync(join(target, path)) && statSync(join(target, path)).isFile())
}

/** In words, because "on for 0%" gets misread. */
export const inWords = (rollout: number) => (rollout === 0 ? 'off for everyone' : rollout === 100 ? 'on for everyone' : `on for ${rollout}% of users`)

/** Which other files set the flag differently, such as "on for everyone in a.json and 2 more files". null when they all agree. */
export function conflict(flag: Pick<Flag, 'rollout' | 'others'>): string | null {
  const different = flag.others.filter((o) => o.rollout !== flag.rollout)
  if (!different.length) return null
  const { rollout } = different[0]!
  return `${inWords(rollout)} in ${someFiles(different.filter((o) => o.rollout === rollout).map((o) => o.file))}`
}

export const someFiles = ([first, ...more]: string[]) => `${first}${more.length ? ` and ${more.length} more ${more.length === 1 ? 'file' : 'files'}` : ''}`
