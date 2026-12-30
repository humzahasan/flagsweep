import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import type { EvalTry, LiveMessage, Run, RunEvent, RunState, Sweep, SweepState } from './types.ts'

const schema = `
CREATE TABLE IF NOT EXISTS sweeps (
  id         TEXT PRIMARY KEY,
  state      TEXT NOT NULL,
  note       TEXT,
  cost_limit REAL NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,
  sweep_id      TEXT REFERENCES sweeps(id),
  flag          TEXT NOT NULL,
  rollout       REAL,
  state         TEXT NOT NULL,
  decision      TEXT,
  reason        TEXT,
  stopped       INTEGER NOT NULL DEFAULT 0,
  reject_reason TEXT,
  age           TEXT,
  model         TEXT,
  agent_version TEXT,
  base_commit   TEXT,
  steps         INTEGER NOT NULL DEFAULT 0,
  cost          REAL NOT NULL DEFAULT 0,
  diff          TEXT,
  check_result  TEXT,
  branch        TEXT,
  pr_url        TEXT,
  created_at    TEXT NOT NULL,
  finished_at   TEXT
);
CREATE INDEX IF NOT EXISTS runs_by_sweep ON runs (sweep_id, state);
CREATE TABLE IF NOT EXISTS events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id     TEXT NOT NULL REFERENCES runs(id),
  at         TEXT NOT NULL,
  step       INTEGER,
  kind       TEXT NOT NULL,
  name       TEXT NOT NULL,
  input      TEXT,
  output     TEXT,
  error      TEXT,
  tokens_in  INTEGER,
  tokens_out INTEGER,
  latency_ms INTEGER
);
CREATE INDEX IF NOT EXISTS events_by_run ON events (run_id, id);
CREATE TABLE IF NOT EXISTS eval_tries (
  run_id        TEXT PRIMARY KEY REFERENCES runs(id),
  agent_version TEXT NOT NULL,
  case_id       TEXT NOT NULL,
  attempt       INTEGER NOT NULL,
  passed        INTEGER NOT NULL,
  checks        TEXT NOT NULL,
  UNIQUE (agent_version, case_id, attempt)
);
`

type Row = Record<string, unknown>
const json = (value: unknown) => (value === undefined || value === null ? null : JSON.stringify(value))
const parse = <T>(value: unknown) => (value === null || value === undefined ? null : (JSON.parse(value as string) as T))

const toRun = (r: Row): Run => ({
  id: r.id as string,
  kind: r.kind as Run['kind'],
  sweepId: r.sweep_id as string | null,
  flag: r.flag as string,
  rollout: r.rollout as number | null,
  state: r.state as RunState,
  decision: r.decision as Run['decision'],
  reason: r.reason as string | null,
  stopped: r.stopped === 1,
  rejectReason: r.reject_reason as string | null,
  age: parse<Run['age']>(r.age),
  model: r.model as string | null,
  agentVersion: r.agent_version as string | null,
  baseCommit: r.base_commit as string | null,
  steps: r.steps as number,
  cost: r.cost as number,
  diff: r.diff as string | null,
  check: parse<Run['check']>(r.check_result),
  branch: r.branch as string | null,
  prUrl: r.pr_url as string | null,
  createdAt: r.created_at as string,
  finishedAt: r.finished_at as string | null,
})

const toEvent = (r: Row): RunEvent => ({
  id: r.id as number,
  runId: r.run_id as string,
  at: r.at as string,
  step: r.step as number | null,
  kind: r.kind as RunEvent['kind'],
  name: r.name as string,
  input: parse(r.input),
  output: parse(r.output),
  error: r.error as string | null,
  tokensIn: r.tokens_in as number | null,
  tokensOut: r.tokens_out as number | null,
  latencyMs: r.latency_ms as number | null,
})

const columns: Partial<Record<keyof Run, string>> = {
  rollout: 'rollout',
  state: 'state',
  decision: 'decision',
  reason: 'reason',
  stopped: 'stopped',
  rejectReason: 'reject_reason',
  age: 'age',
  model: 'model',
  agentVersion: 'agent_version',
  baseCommit: 'base_commit',
  steps: 'steps',
  cost: 'cost',
  diff: 'diff',
  check: 'check_result',
  branch: 'branch',
  prUrl: 'pr_url',
  finishedAt: 'finished_at',
}

export type NewRun = Pick<Run, 'flag'> & Partial<Pick<Run, 'kind' | 'sweepId' | 'rollout' | 'age'>>
export type NewEvent = Pick<RunEvent, 'kind' | 'name'> & Partial<Omit<RunEvent, 'id' | 'runId' | 'at'>>

/** Everything FlagSweep remembers. One SQLite file, or ":memory:" in tests. */
export class Store {
  readonly db: Database.Database
  private readonly live = new EventEmitter().setMaxListeners(0)

  constructor(path: string) {
    this.db = new Database(path)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.exec(schema)
  }

  // Runs

  createRun(input: NewRun): Run {
    const id = randomUUID().slice(0, 8)
    this.db
      .prepare(
        `INSERT INTO runs (id, kind, sweep_id, flag, rollout, state, age, created_at)
         VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)`,
      )
      .run(id, input.kind ?? 'agent', input.sweepId ?? null, input.flag, input.rollout ?? null, json(input.age), now())
    this.addEvent(id, { kind: 'state', name: 'queued' })
    return this.run(id)!
  }

  run(id: string): Run | null {
    const row = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as Row | undefined
    return row ? toRun(row) : null
  }

  /** Newest first and without diffs. Eval runs are left out, because they have their own page. */
  runs(filter: { sweepId?: string; state?: RunState } = {}): Run[] {
    const where = ["kind != 'eval'"]
    const args: string[] = []
    if (filter.sweepId) where.push('sweep_id = ?') && args.push(filter.sweepId)
    if (filter.state) where.push('state = ?') && args.push(filter.state)
    const sql = `SELECT * FROM runs WHERE ${where.join(' AND ')} ORDER BY created_at DESC, rowid DESC`
    return (this.db.prepare(sql).all(...args) as Row[]).map((row) => withoutDiff(toRun(row)))
  }

  /** Saves fields without telling anyone. Use move() to change the state. */
  updateRun(id: string, change: Partial<Run>): Run {
    const keys = (Object.keys(change) as (keyof Run)[]).filter((k) => columns[k])
    if (keys.length) {
      const values = keys.map((k) => (k === 'age' || k === 'check' ? json(change[k]) : k === 'stopped' ? Number(change[k]) : change[k]))
      this.db
        .prepare(`UPDATE runs SET ${keys.map((k) => `${columns[k]} = ?`).join(', ')} WHERE id = ?`)
        .run(...values, id)
    }
    return this.run(id)!
  }

  /**
   * Changes the state, but only from a state you name. Returns null when the run has already moved
   * on, which is what stops a double click from approving twice.
   */
  move(id: string, from: RunState[], to: RunState, change: Partial<Run> = {}): Run | null {
    const moved = this.db.transaction(() => {
      const current = this.run(id)
      if (!current || !from.includes(current.state)) return false
      const ended = to !== 'queued' && to !== 'running' && to !== 'review'
      this.updateRun(id, { ...change, state: to, ...(ended ? { finishedAt: now() } : {}) })
      return true
    })()
    if (!moved) return null
    this.addEvent(id, { kind: 'state', name: to, output: change.rejectReason ?? change.reason ?? null })
    return this.run(id)!
  }

  // Events

  addEvent(runId: string, event: NewEvent): RunEvent {
    const at = now()
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO events (run_id, at, step, kind, name, input, output, error, tokens_in, tokens_out, latency_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runId, at, event.step ?? null, event.kind, event.name, json(event.input), json(event.output),
        event.error ?? null, event.tokensIn ?? null, event.tokensOut ?? null, event.latencyMs ?? null,
      )
    const saved = toEvent(this.db.prepare('SELECT * FROM events WHERE id = ?').get(lastInsertRowid) as Row)
    this.live.emit('message', { event: saved, run: withoutDiff(this.run(runId)!) } satisfies LiveMessage)
    return saved
  }

  events(filter: { runId?: string; after?: number }): RunEvent[] {
    const sql = `SELECT events.* FROM events JOIN runs ON runs.id = events.run_id
      WHERE events.id > ? AND ${filter.runId ? 'run_id = ?' : "runs.kind != 'eval'"} ORDER BY events.id`
    const args = filter.runId ? [filter.after ?? 0, filter.runId] : [filter.after ?? 0]
    return (this.db.prepare(sql).all(...args) as Row[]).map(toEvent)
  }

  lastEventId(): number {
    return (this.db.prepare('SELECT coalesce(max(id), 0) AS id FROM events').get() as { id: number }).id
  }

  onMessage(listener: (message: LiveMessage) => void): () => void {
    this.live.on('message', listener)
    return () => this.live.off('message', listener)
  }

  // Sweeps

  createSweep(costLimit: number): Sweep {
    const id = randomUUID().slice(0, 8)
    this.db.prepare(`INSERT INTO sweeps (id, state, cost_limit, created_at) VALUES (?, 'running', ?, ?)`).run(id, costLimit, now())
    return this.sweep(id)!
  }

  sweep(id: string): Sweep | null {
    const row = this.db.prepare('SELECT * FROM sweeps WHERE id = ?').get(id) as Row | undefined
    if (!row) return null
    const counts: Sweep['counts'] = { queued: 0, running: 0, review: 0, pr_open: 0, left: 0, handed: 0, rejected: 0 }
    let cost = 0
    const groups = this.db
      .prepare('SELECT state, count(*) AS n, sum(cost) AS cost FROM runs WHERE sweep_id = ? GROUP BY state')
      .all(id) as { state: RunState; n: number; cost: number }[]
    for (const g of groups) {
      counts[g.state] = g.n
      cost += g.cost
    }
    return {
      id,
      state: row.state as SweepState,
      note: row.note as string | null,
      costLimit: row.cost_limit as number,
      cost,
      counts,
      createdAt: row.created_at as string,
    }
  }

  latestSweep(): Sweep | null {
    const row = this.db.prepare('SELECT id FROM sweeps ORDER BY created_at DESC, rowid DESC LIMIT 1').get() as Row | undefined
    return row ? this.sweep(row.id as string) : null
  }

  updateSweep(id: string, change: { state: SweepState; note: string | null; costLimit?: number }): Sweep {
    this.db
      .prepare('UPDATE sweeps SET state = ?, note = ?, cost_limit = coalesce(?, cost_limit) WHERE id = ?')
      .run(change.state, change.note, change.costLimit ?? null, id)
    return this.sweep(id)!
  }

  // Evals

  /** Every saved try, with the version it scored. */
  evalTries(): (EvalTry & { agentVersion: string })[] {
    const rows = this.db
      .prepare(
        `SELECT t.agent_version, t.case_id, t.attempt, t.run_id, t.passed, t.checks, runs.cost
         FROM eval_tries t JOIN runs ON runs.id = t.run_id ORDER BY t.attempt`,
      )
      .all() as Row[]
    return rows.map((r) => ({
      agentVersion: r.agent_version as string,
      caseId: r.case_id as string,
      attempt: r.attempt as number,
      runId: r.run_id as string,
      passed: r.passed === 1,
      checks: parse<EvalTry['checks']>(r.checks)!,
      cost: r.cost as number,
    }))
  }

  saveEvalTry(agentVersion: string, result: Omit<EvalTry, 'cost'>): void {
    this.db
      .prepare('INSERT INTO eval_tries (run_id, agent_version, case_id, attempt, passed, checks) VALUES (?, ?, ?, ?, ?, ?)')
      .run(result.runId, agentVersion, result.caseId, result.attempt, result.passed ? 1 : 0, json(result.checks))
  }

  close() {
    this.db.close()
  }
}

export const withoutDiff = (run: Run): Run => ({ ...run, diff: null })

const now = () => new Date().toISOString()
