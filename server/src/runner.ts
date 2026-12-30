import { runAgent, versionOf } from './agent/loop.ts'
import { Workspace } from './agent/workspace.ts'
import { UserError, type Deps } from './app.ts'
import { listFlags } from './flags/index.ts'
import type { Run, RunState } from './types.ts'

const open: RunState[] = ['queued', 'running', 'review']

/** Starts runs and keeps a fixed number of them going at once. */
export class Runner {
  private readonly queue: string[] = []
  private readonly active = new Set<string>()

  constructor(private readonly deps: Deps) {
    // Runs don't survive a restart, because their temporary copy is gone.
    for (const state of ['queued', 'running'] as const) {
      for (const run of deps.store.runs({ state })) {
        deps.store.move(run.id, [state], 'handed', {
          decision: 'hand_over',
          reason: 'The server stopped during this run. Start a new run for this flag.',
        })
      }
    }
  }

  async start(flagName: string): Promise<Run> {
    const { config, store, model, modelProblem } = this.deps
    if (!model) throw new UserError(modelProblem ?? 'No model is set up', 409)
    const list = await listFlags(config, this.now())
    const flag = list.flags.find((f) => f.name === flagName)
    if (!flag) throw new UserError(`There is no flag called "${flagName}"`, 404)
    if (store.runs().some((r) => r.flag === flagName && open.includes(r.state))) {
      throw new UserError(`"${flagName}" already has an open run. Finish that one first.`, 409)
    }
    const run = store.createRun({ flag: flagName, rollout: flag.rollout, age: flag.age })
    this.queue.push(run.id)
    this.next()
    return run
  }

  private next(): void {
    while (this.queue.length && this.active.size < this.deps.config.limits.atOnce) {
      const id = this.queue.shift()!
      this.active.add(id)
      void this.work(id).finally(() => {
        this.active.delete(id)
        this.next()
      })
    }
  }

  private async work(id: string): Promise<void> {
    const { config, store, timeouts } = this.deps
    const model = this.deps.model!
    const run = store.move(id, ['queued'], 'running', { model: model.id, agentVersion: versionOf(config, model) })
    if (!run) return
    let workspace: Workspace | null = null
    try {
      const now = this.now()
      const list = await listFlags(config, now)
      workspace = await Workspace.create(config)
      store.updateRun(id, { baseCommit: workspace.baseCommit })
      const { decision, reason, diff, check } = await runAgent({
        runId: id, flag: run.flag, list, workspace, model, config, store, now, ...(timeouts ? { timeouts } : {}),
      })
      const to = decision === 'leave' ? 'left' : decision === 'hand_over' ? 'handed' : 'review'
      store.move(id, ['running'], to, { decision, reason, diff, check })
    } catch (error) {
      console.error(error)
      store.move(id, ['running'], 'handed', {
        decision: 'hand_over',
        reason: 'Something went wrong in the server during this run. Its log has the details.',
      })
    } finally {
      await workspace?.dispose()
    }
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date()
  }
}
