import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runAgent, versionOf } from '../agent/loop.ts'
import { Workspace } from '../agent/workspace.ts'
import type { Deps } from '../app.ts'
import { noModel, UserError } from '../errors.ts'
import type { Config } from '../config.ts'
import { listFlags, readerFor } from '../flags/index.ts'
import type { ModelClient } from '../models/client.ts'
import type { EvalReport, EvalTry, EvalVersion, FlagList, FlagRecord } from '../types.ts'
import { cases, triesPerCase, type Case } from './cases.ts'
import { score, type Files } from './score.ts'

const fixture = fileURLToPath(new URL('../../../evals/fixture', import.meta.url))
const packages = fileURLToPath(new URL('../../../node_modules', import.meta.url))
/** Never moves, so ages, and with them the right decisions, stay the same. */
const today = new Date('2026-12-30T12:00:00Z')

/** Limits, prices and the model are yours. Everything about the app is fixed, whatever your target is. */
const evalConfig = (config: Config, target: string): Config => ({
  ...config,
  target,
  source: ['src'],
  flagFile: 'flags.json',
  flagFunctions: ['useFlag'],
  fields: { name: 'key', rollout: 'rollout', addedAt: 'createdAt', changedAt: 'updatedAt', permanent: 'permanent' },
  staleDays: 90,
})

/** A copy of the frozen app, ready to run tries on. */
export type Bench = { config: Config; list: FlagList; records: FlagRecord[]; remove: () => void }

export async function setUp(base: Config): Promise<Bench> {
  // Outside any git repo, so no commit can change how old a flag looks.
  const target = mkdtempSync(join(tmpdir(), 'flagsweep-evals-'))
  cpSync(fixture, target, { recursive: true })
  if (existsSync(packages)) symlinkSync(packages, join(target, 'node_modules'))
  const config = evalConfig(base, target)
  const remove = () => rmSync(target, { recursive: true, force: true })
  try {
    const list = await listFlags(config, today)
    const records = readerFor(config.flagFile).read(await readFile(join(target, config.flagFile), 'utf8'), config.fields)
    return { config, list, records, remove }
  } catch (error) {
    remove()
    throw error
  }
}

/** How a try ended: scored, or stopped by something that says nothing about the agent. */
export type Outcome = { try: EvalTry } | { stopped: NonNullable<EvalReport['stopped']> }

/** One run of one case, scored and saved. */
export async function tryCase(deps: Deps, model: ModelClient, bench: Bench, task: Case, tryNumber: number): Promise<Outcome> {
  const { store, timeouts } = deps
  const { config, list, records } = bench
  const flag = list.flags.find((f) => f.name === task.id)
  const agentVersion = versionOf(config, model)
  const { id } = store.createRun({ kind: 'eval', flag: task.id, rollout: flag?.rollout ?? null, age: flag?.age ?? null })
  store.move(id, ['queued'], 'running', { model: model.id, agentVersion })
  let workspace: Workspace | null = null
  try {
    workspace = await Workspace.create(config)
    const before = await filesOf(workspace, config)
    const { failure, ...finish } = await runAgent({
      runId: id, flag: task.id, list, workspace, model, config, store, ...(timeouts ? { timeouts } : {}),
    })
    const { decision, reason, diff, check, stopped = false } = finish
    const to = decision === 'leave' ? 'left' : decision === 'hand_over' ? 'handed' : 'review'
    store.move(id, ['running'], to, { decision, reason, diff, check, stopped })
    if (failure === 'provider') return { stopped: { by: 'provider', reason } }

    const after = await filesOf(workspace, config)
    const checks = await score({ case: task, finish, events: store.events({ runId: id }), before, after, flagFile: config.flagFile, records })
    const result = { caseId: task.id, tryNumber, runId: id, passed: checks.every((c) => c.ok), checks }
    store.saveEvalTry(agentVersion, result)
    return { try: { ...result, cost: store.run(id)!.cost } }
  } catch (error) {
    console.error(error)
    const reason = 'Something went wrong in the server during a try. Its log has the details.'
    store.move(id, ['running'], 'handed', { decision: 'hand_over', stopped: true, reason })
    return { stopped: { by: 'server', reason } }
  } finally {
    await workspace?.dispose()
  }
}

async function filesOf(workspace: Workspace, config: Config): Promise<Files> {
  const paths = workspace.files().filter((path) => path === config.flagFile || path.startsWith('src/'))
  return new Map(await Promise.all(paths.map(async (path) => [path, await workspace.read(path)] as const)))
}

/** Runs the cases for the current agent version and keeps the results. */
export class Evals {
  private running = false
  private stopped: EvalReport['stopped'] = null

  constructor(private readonly deps: Deps) {
    // A try doesn't survive a restart. It isn't saved, so the next start runs it again.
    const left = deps.store.db.prepare("SELECT id FROM runs WHERE kind = 'eval' AND state IN ('queued', 'running')").all() as { id: string }[]
    for (const { id } of left) {
      deps.store.move(id, ['queued', 'running'], 'handed', { decision: 'hand_over', stopped: true, reason: 'The server stopped during this try.' })
    }
  }

  report(): EvalReport {
    const { config, model, store } = this.deps
    const saved = store.evalTries()
    const versions = new Map<string, EvalVersion>()
    // Every run counts towards the cost, also one that was stopped and never became a try.
    const spent = store.db
      .prepare(
        `SELECT agent_version AS agentVersion, model, min(created_at) AS createdAt, sum(cost) AS cost FROM runs
         WHERE kind = 'eval' AND agent_version IS NOT NULL GROUP BY agent_version ORDER BY min(created_at) DESC, min(rowid) DESC`,
      )
      .all() as { agentVersion: string; model: string; createdAt: string; cost: number }[]
    for (const row of spent) {
      const tries = saved.filter((t) => t.agentVersion === row.agentVersion).map(({ agentVersion: _, ...t }) => t)
      versions.set(row.agentVersion, { ...row, tries, complete: tries.length === cases.length * triesPerCase })
    }

    let next: EvalReport['next'] = null
    if (model) {
      const version = versionOf(evalConfig(config, ''), model)
      next = {
        agentVersion: version,
        model: model.id,
        runs: this.missing(version).length,
        spent: versions.get(version)?.cost ?? 0,
        costLimit: config.limits.sweepCost,
      }
    }
    const overLimit = next && !this.running && next.runs > 0 && next.spent >= next.costLimit
    return {
      cases: cases.map(({ id, title, situation, level, expected }) => ({ id, title, situation, level, expected })),
      versions: [...versions.values()].filter((v) => v.tries.length > 0 || v.agentVersion === next?.agentVersion),
      running: this.running,
      next,
      stopped: overLimit ? { by: 'cost', reason: limitReached(next!.costLimit) } : this.stopped,
    }
  }

  /** Starts the missing tries of the current version and returns at once. */
  start(): void {
    const { model, modelProblem } = this.deps
    if (!model) throw new UserError(modelProblem ?? noModel, 409)
    if (this.running) throw new UserError('The evals are already running. Wait for them to finish.', 409)
    const { next } = this.report()
    if (!next!.runs) throw new UserError('Every case already has its three tries. Change the prompt or the model to make a new version.', 409)
    if (next!.spent >= next!.costLimit) throw new UserError(limitReached(next!.costLimit), 409)
    this.running = true
    this.stopped = null
    void this.work(model, next!.agentVersion).finally(() => (this.running = false))
  }

  private missing(agentVersion: string): { task: Case; tryNumber: number }[] {
    const done = new Set(this.deps.store.evalTries().filter((t) => t.agentVersion === agentVersion).map((t) => `${t.caseId} ${t.tryNumber}`))
    // One try of every case before the second of any, so a stopped eval still covers them all.
    return Array.from({ length: triesPerCase }, (_, i) => i + 1)
      .flatMap((tryNumber) => cases.map((task) => ({ task, tryNumber })))
      .filter(({ task, tryNumber }) => !done.has(`${task.id} ${tryNumber}`))
  }

  private async work(model: ModelClient, agentVersion: string): Promise<void> {
    const { config, store } = this.deps
    const queue = this.missing(agentVersion)
    const cost = store.db.prepare("SELECT coalesce(sum(cost), 0) AS cost FROM runs WHERE kind = 'eval' AND agent_version = ?")
    let bench: Bench | null = null
    try {
      bench = await setUp(config)
      const next = async () => {
        while (!this.stopped && queue.length) {
          if ((cost.get(agentVersion) as { cost: number }).cost >= config.limits.sweepCost) return
          const { task, tryNumber } = queue.shift()!
          const outcome = await tryCase(this.deps, model, bench!, task, tryNumber)
          if ('stopped' in outcome) this.stopped = outcome.stopped
        }
      }
      await Promise.all(Array.from({ length: config.limits.atOnce }, next))
    } catch (error) {
      console.error(error)
      this.stopped = { by: 'server', reason: 'The evals could not start. The server log has the details.' }
    } finally {
      bench?.remove()
    }
  }
}

const limitReached = (limit: number) =>
  `The evals for this version reached the cost limit of $${limit.toFixed(2)}. To run the rest, raise "limits.sweepCost" in the config and restart the server.`
