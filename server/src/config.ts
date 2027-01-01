import { existsSync, readFileSync } from 'node:fs'
import { dirname, posix, resolve } from 'node:path'
import type { Price } from './models/client.ts'
import type { Limits } from './types.ts'

/** The names your flag file uses for each part of a flag. */
export type FieldMap = {
  /** The key that holds the flags, when a JSON file holds more than flags. Dots lead further in. */
  flags?: string
  name: string
  rollout: string
  addedAt?: string
  changedAt?: string
  permanent?: string
}

export type Config = {
  /** Absolute path of the app to sweep. */
  target: string
  /** Folders with source code, inside the target. */
  source: string[]
  /** The flag file, inside the target. */
  flagFile: string
  /** More flag files, such as one for each environment. In a path, * stands for any part of a name. */
  otherFlagFiles?: string[]
  /** Functions that read a flag, such as useFlag. */
  flagFunctions: string[]
  fields: FieldMap
  staleDays: number
  baseBranch: string
  model: string | null
  limits: Limits
  prices: Record<string, Price>
}

const defaults = {
  source: ['src'],
  flagFile: 'flags.json',
  flagFunctions: ['useFlag'],
  fields: { name: 'key', rollout: 'rollout' },
  staleDays: 90,
  baseBranch: 'main',
  model: null,
  limits: { steps: 15, minutes: 10, runCost: 0.5, sweepCost: 5, atOnce: 3 },
  prices: {},
}

export function loadConfig(path: string, env: NodeJS.ProcessEnv = process.env): Config {
  if (!existsSync(path)) throw new Error(`There is no config file at ${path}`)
  const file = JSON.parse(readFileSync(path, 'utf8')) as Partial<Config>
  if (!file.target) throw new Error('The config file needs a "target": the folder of the app to sweep')
  const config: Config = {
    ...defaults,
    ...file,
    target: resolve(dirname(path), file.target),
    limits: { ...defaults.limits, ...file.limits },
    model: env.FLAGSWEEP_MODEL || file.model || null,
  }
  if (!existsSync(config.target)) throw new Error(`The target folder does not exist: ${config.target}`)
  config.source = config.source.map((path) => insideTarget('source', path))
  config.flagFile = insideTarget('flagFile', config.flagFile)
  config.otherFlagFiles &&= [config.otherFlagFiles].flat().map((path) => insideTarget('otherFlagFiles', path))
  return config
}

/** The same path however it was written: "./src/" becomes "src". The whole target is ".". */
function insideTarget(setting: string, path: string): string {
  const clean = posix.normalize(path.replaceAll('\\', '/')).replace(/(?<=.)\/$/, '')
  if (clean.startsWith('..') || posix.isAbsolute(clean)) throw new Error(`"${setting}" has to be a path inside the target, not ${path}`)
  return clean
}

const generated = new Set(['dist', 'build', 'coverage'])

/** True for a path that the config counts as source code, which is the only code that is read for flags and may be edited. */
export function inSource(config: Pick<Config, 'source'>, path: string): boolean {
  const parts = path.split('/')
  if (parts.includes('node_modules')) return false
  // With the whole target as source, the folders that a build writes at the top are not.
  return config.source.some((folder) => (folder === '.' ? !generated.has(parts[0]!) : path.startsWith(`${folder}/`)))
}
