import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { onTestFinished } from 'vitest'
import { createApp, type Deps } from '../src/app.ts'
import type { Config } from '../src/config.ts'
import { scriptedModel, type Script } from '../src/models/scripted.ts'
import { Store } from '../src/store.ts'
import type { Run, RunDetail, RunState, SweepStatus } from '../src/types.ts'
import { goodRun, smallApp, today, writeFiles } from './small-app.ts'

export * from './small-app.ts'

export function writeApp(files: Record<string, string>, options: { git?: boolean } = {}): string {
  const target = mkdtempSync(join(tmpdir(), 'flagsweep-test-'))
  onTestFinished(() => rmSync(target, { recursive: true, force: true }))
  writeFiles(target, files, options)
  return target
}

type Options = Partial<Omit<Deps, 'config'>> & {
  files?: Record<string, string>
  target?: string
  git?: boolean
  script?: Script
  config?: Partial<Config>
}

export function start(options: Options = {}) {
  const { files, target: given, git: inGit, script, config, ...deps } = options
  const target = given ?? writeApp(files ?? smallApp, { git: inGit ?? false })
  const store = deps.store ?? new Store(':memory:')
  const app = createApp({
    config: {
      target,
      source: ['src'],
      flagFile: 'flags.json',
      flagFunctions: ['useFlag'],
      fields: { name: 'key', rollout: 'rollout', addedAt: 'createdAt', changedAt: 'updatedAt', permanent: 'permanent' },
      staleDays: 90,
      baseBranch: 'main',
      model: null,
      limits: { steps: 15, minutes: 10, runCost: 0.5, sweepCost: 5, atOnce: 3 },
      prices: {},
      ...config,
    },
    store,
    model: scriptedModel(script ?? goodRun),
    now: () => today,
    ...deps,
  })
  onTestFinished(async () => {
    await app.close()
  })
  return { app, store, target }
}

export async function get<T>(app: FastifyInstance, url: string): Promise<T> {
  return (await app.inject(url)).json() as T
}

export const post = (app: FastifyInstance, url: string, payload: object = {}) => app.inject({ method: 'POST', url, payload })

/** Waits until a run is no longer queued or running, the way the console would see it. */
export async function settled(app: FastifyInstance, id: string, busy: RunState[] = ['queued', 'running']): Promise<RunDetail> {
  while (true) {
    const detail = await get<RunDetail>(app, `/api/runs/${id}`)
    if (!busy.includes(detail.run.state)) return detail
    await new Promise((done) => setTimeout(done, 15))
  }
}

export async function runFlag(app: FastifyInstance, flag: string): Promise<RunDetail> {
  const response = await post(app, '/api/runs', { flag })
  if (response.statusCode !== 201) throw new Error(response.body)
  return settled(app, response.json<Run>().id)
}

/** Waits until the sweep is done or paused, and its last runs have ended. */
export async function sweepEnded(app: FastifyInstance): Promise<SweepStatus> {
  while (true) {
    const sweep = await get<SweepStatus>(app, '/api/sweep')
    if (sweep.state !== 'running' && sweep.counts.running === 0) return sweep
    await new Promise((done) => setTimeout(done, 10))
  }
}
