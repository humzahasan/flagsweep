import { runAgent, versionOf } from './agent/loop.ts'
import { Workspace } from './agent/workspace.ts'
import type { Deps } from './app.ts'
import { noModel, UserError } from './errors.ts'
import { listFlags } from './flags/index.ts'
import { headCommit } from './git.ts'
import type { FlagList, Run, RunState, Sweep, SweepStatus } from './types.ts'
import { removeUnused } from './unused.ts'

const open: RunState[] = ['queued', 'running', 'review']
/** A person has answered these, or will, so a sweep leaves their flags out. */
const skippedBySweep: RunState[] = [...open, 'approved', 'rejected']

/** Starts runs, keeps a fixed number of them going at once, and holds a sweep to its cost limit. */
export class Runner {
  /** Runs that someone started by hand. They go before the rest of a sweep. */
  private readonly queue: string[] = []
  private readonly active = new Set<string>()

  constructor(private readonly deps: Deps) {
    const { store } = deps
    // A run doesn't survive a restart, because its temporary copy is gone. A sweep keeps the runs it hadn't started.
    for (const run of [...store.runs({ state: 'running' }), ...store.runs({ state: 'queued' })]) {
      if (run.state === 'queued' && run.sweepId && run.kind === 'agent') continue
      store.move(run.id, ['queued', 'running'], 'handed', {
        decision: 'hand_over',
        stopped: true,
        reason: 'The server stopped during this run. Start a new run for this flag.',
      })
    }
    const sweep = store.latestSweep()
    if (sweep?.state === 'running') store.updateSweep(sweep.id, { state: 'paused', note: 'The server restarted.' })
    this.next()
  }

  // Single runs

  async start(flagName: string): Promise<Run> {
    this.needModel()
    const { store } = this.deps
    const list = await this.list()
    const flag = list.flags.find((f) => f.name === flagName)
    if (!flag) throw new UserError(`There is no flag called “${flagName}”. Reload the Flags page to see the flags there are now.`, 404)
    const current = store.runs().find((r) => r.kind === 'agent' && r.flag === flagName && open.includes(r.state))
    if (current?.state === 'queued' && current.sweepId && store.sweep(current.sweepId)?.state === 'paused' && !this.queue.includes(current.id)) {
      return this.enqueue(current)
    }
    if (current) throw new UserError(`"${flagName}" already has an open run. Finish that one first.`, 409)
    return this.enqueue(store.createRun({ flag: flagName, rollout: flag.rollout, age: flag.age }))
  }

  /** One diff for every unused entry that is old enough. It needs no model. */
  async startUnused(): Promise<Run> {
    const list = await this.list()
    if (!list.removableUnused.length) throw new UserError(`No unused entry is ${list.staleDays} or more days old, so there is nothing to remove yet.`, 409)
    if (this.lastUnused(open)) throw new UserError('There is already a diff with unused entries. Finish that one first.', 409)
    return this.removeUnused(list, null)
  }

  // Sweeps

  /**
   * The flags that a sweep would start a run for. It leaves out flags that wait for a person or got an answer from one,
   * and flags that the agent already decided on in this same commit, so that nobody pays twice for one answer.
   */
  async sweepable(list: FlagList): Promise<string[]> {
    const head = await headCommit(this.deps.config.target)
    const newest = new Map<string, Run>()
    for (const run of this.deps.store.runs()) if (run.kind === 'agent' && !newest.has(run.flag)) newest.set(run.flag, run)
    const answered = (run: Run) => skippedBySweep.includes(run.state) || (!run.stopped && head !== null && run.baseCommit === head)
    return list.flags.filter((f) => f.group === 'run' && !(newest.has(f.name) && answered(newest.get(f.name)!))).map((f) => f.name)
  }

  latestSweep(): SweepStatus | null {
    const sweep = this.deps.store.latestSweep()
    return sweep && this.status(sweep)
  }

  async startSweep(): Promise<SweepStatus> {
    this.needModel()
    const { store, config } = this.deps
    const list = await this.list()
    const names = await this.sweepable(list)
    const last = store.latestSweep()
    if (last && last.state !== 'done') {
      throw new UserError(last.state === 'paused' ? 'The last sweep is paused. Continue that one.' : 'A sweep is already running.', 409)
    }
    const unused = this.needsUnusedDiff(list)
    if (!names.length && !unused) throw new UserError('No flag needs a run right now.', 409)

    const sweep = store.createSweep(config.limits.sweepCost)
    for (const name of names) {
      const flag = list.flags.find((f) => f.name === name)!
      store.createRun({ flag: name, sweepId: sweep.id, rollout: flag.rollout, age: flag.age })
    }
    if (unused) this.removeUnused(list, sweep.id)
    this.next()
    return this.latestSweep()!
  }

  pauseSweep(): SweepStatus {
    const sweep = this.deps.store.latestSweep()
    if (sweep?.state !== 'running') throw new UserError('No sweep is running.', 409)
    return this.status(this.deps.store.updateSweep(sweep.id, { state: 'paused', note: 'You paused it. Runs that had started will finish.' }))
  }

  continueSweep(): SweepStatus {
    this.needModel()
    const sweep = this.latestSweep()
    if (sweep?.state !== 'paused') throw new UserError('No sweep is paused.', 409)
    this.deps.store.updateSweep(sweep.id, { state: 'running', note: null, costLimit: sweep.nextLimit })
    this.next()
    return this.latestSweep()!
  }

  private status(sweep: Sweep): SweepStatus {
    const { runCost, sweepCost } = this.deps.config.limits
    return { ...sweep, nextLimit: fits(sweep.cost, runCost, sweep.costLimit) ? sweep.costLimit : sweep.costLimit + sweepCost }
  }

  // Doing the work

  private enqueue(run: Run): Run {
    this.queue.push(run.id)
    this.next()
    return run
  }

  private next(): void {
    while (this.active.size < this.deps.config.limits.atOnce) {
      const id = this.queue.shift() ?? this.nextInSweep()
      if (!id) return
      this.active.add(id)
      void this.work(id).finally(() => {
        this.active.delete(id)
        this.next()
      })
    }
    // Every place is taken, but a sweep may just have finished its last run.
    this.nextInSweep()
  }

  /** The next queued run that the cost limit still has room for. Also ends or pauses the sweep when there is none. */
  private nextInSweep(): string | null {
    const { store, config } = this.deps
    const { runCost } = config.limits
    const sweep = store.latestSweep()
    if (!sweep || sweep.state === 'done') return null
    const runs = store.runs({ sweepId: sweep.id })
    const started = (r: Run) => r.state === 'running' || this.queue.includes(r.id)
    const waiting = runs.findLast((r) => r.state === 'queued' && !started(r))
    const busy = runs.some(started)
    if (!waiting) {
      if (!busy) store.updateSweep(sweep.id, { state: 'done', note: null })
      return null
    }
    if (sweep.state === 'paused') return null
    // A run that is still going may use all of its own limit, so that much is set aside for it.
    const spent = runs.reduce((sum, r) => sum + (r.state === 'running' && r.kind === 'agent' ? Math.max(r.cost, runCost) : r.cost), 0)
    if (fits(spent, runCost, sweep.costLimit)) return waiting.id
    if (!busy) store.updateSweep(sweep.id, { state: 'paused', note: `Another run could pass the cost limit of $${sweep.costLimit.toFixed(2)}.` })
    return null
  }

  private async work(id: string): Promise<void> {
    const { config, store, timeouts } = this.deps
    const model = this.deps.model!
    const run = store.move(id, ['queued'], 'running', { model: model.id, agentVersion: versionOf(config, model) })
    if (!run) return
    await this.inWorkspace(id, async (workspace, list) => {
      const { decision, reason, diff, check, stopped = false, failure } = await runAgent({
        runId: id, flag: run.flag, list, workspace, model, config, store, ...(timeouts ? { timeouts } : {}),
      })
      const to = decision === 'leave' ? 'left' : decision === 'hand_over' ? 'handed' : 'review'
      // A wrong key or an empty account fails every flag, so the rest of the queue waits.
      const sweep = run.sweepId ? store.sweep(run.sweepId) : null
      if (failure && sweep?.state === 'running') store.updateSweep(sweep.id, { state: 'paused', note: reason })
      store.move(id, ['running'], to, { decision, reason, diff, check, stopped })
    })
  }

  private removeUnused(list: FlagList, sweepId: string | null): Run {
    const { config, store } = this.deps
    const names = list.removableUnused
    const run = store.createRun({ kind: 'unused', sweepId, flag: names.length === 1 ? '1 unused entry' : `${names.length} unused entries` })
    store.move(run.id, ['queued'], 'running')
    void this.inWorkspace(run.id, async (workspace) => {
      const { ok, reason, diff, check } = await removeUnused(list.flags.filter((f) => names.includes(f.name)), list.language, workspace, config)
      store.addEvent(run.id, { kind: 'tool', name: 'remove_entries', input: { entries: names }, output: ok ? 'Removed' : reason })
      store.move(run.id, ['running'], ok ? 'review' : 'handed', { decision: ok ? 'remove_unused' : 'hand_over', reason, diff, check })
    }).finally(() => this.next())
    return store.run(run.id)!
  }

  private async inWorkspace(id: string, work: (workspace: Workspace, list: FlagList) => Promise<void>): Promise<void> {
    const { config, store } = this.deps
    let workspace: Workspace | null = null
    try {
      const list = await this.list()
      workspace = await Workspace.create(config)
      store.updateRun(id, { baseCommit: workspace.baseCommit })
      await work(workspace, list)
    } catch (error) {
      console.error(error)
      store.move(id, ['running'], 'handed', {
        decision: 'hand_over',
        stopped: true,
        reason: 'Something went wrong in the server during this run. Its log has the details.',
      })
    } finally {
      await workspace?.dispose()
    }
  }

  private lastUnused(states: RunState[]): Run | null {
    const last = this.deps.store.runs().find((r) => r.kind === 'unused')
    return last && states.includes(last.state) ? last : null
  }

  /** False when a person already has, or already answered, a diff with every one of these entries. */
  private needsUnusedDiff(list: FlagList): boolean {
    if (!list.removableUnused.length || this.lastUnused(open)) return false
    const last = this.lastUnused(skippedBySweep)
    if (!last) return true
    const event = this.deps.store.events({ runId: last.id }).find((e) => e.name === 'remove_entries')
    const seen = new Set((event?.input as { entries: string[] } | undefined)?.entries)
    return list.removableUnused.some((name) => !seen.has(name))
  }

  private needModel(): void {
    if (!this.deps.model) throw new UserError(this.deps.modelProblem ?? noModel, 409)
  }

  private list(): Promise<FlagList> {
    return listFlags(this.deps.config, this.deps.now?.() ?? new Date())
  }
}

/** Room for one more run. The small extra is for sums such as 0.1 + 0.2. */
const fits = (spent: number, runCost: number, limit: number) => spent + runCost <= limit + 1e-9
