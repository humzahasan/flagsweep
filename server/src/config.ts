import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { Price } from './models/client.ts'
import type { Limits } from './types.ts'

/** The names your flag file uses for each part of a flag. */
export type FieldMap = {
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
  limits: { steps: 15, runCost: 0.5, sweepCost: 5, atOnce: 3 },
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
  return config
}
