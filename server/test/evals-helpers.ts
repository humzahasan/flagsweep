// Ways into the evals that the test files share.
import { readdirSync } from 'node:fs'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll } from 'vitest'
import { cases } from '../src/evals/cases.ts'
import { setUp, tryCase, type Bench } from '../src/evals/runner.ts'
import { score, type Files } from '../src/evals/score.ts'
import { readerFor } from '../src/flags/index.ts'
import { loadConfig } from '../src/config.ts'
import type { ModelClient } from '../src/models/client.ts'
import { Store } from '../src/store.ts'
import type { EvalCheck, EvalReport, EvalTry, RunEvent } from '../src/types.ts'
import { answering, source, type Answer, type Change } from './evals-solutions.ts'
import { get } from './helpers.ts'

export async function evalsDone(app: FastifyInstance): Promise<EvalReport> {
  while (true) {
    const report = await get<EvalReport>(app, '/api/evals')
    if (!report.running) return report
    await new Promise((done) => setTimeout(done, 50))
  }
}

/** One scored try of one case, the way the evals run it. Call inside a test file, outside any test. */
export function frozenApp() {
  let bench: Bench
  let store: Store
  beforeAll(async () => {
    store = new Store(':memory:')
    const { limits } = loadConfig(new URL('../../flagsweep.config.json', import.meta.url).pathname, {})
    bench = await setUp({ target: '', source: [], flagFile: '', flagFunctions: [], fields: { name: '', rollout: '' }, staleDays: 0, baseBranch: 'main', model: null, limits, prices: {} })
  })
  afterAll(() => bench.remove())

  let tryNumber = 0
  return async (id: string, answer: Answer | ModelClient): Promise<EvalTry> => {
    const model = 'next' in answer ? answer : answering({ [id]: answer })
    const outcome = await tryCase({ config: bench.config, store, model }, model, bench, cases.find((c) => c.id === id)!, ++tryNumber)
    if (!('try' in outcome)) throw new Error(outcome.stopped.reason)
    return outcome.try
  }
}

export const failures = (result: { checks: EvalCheck[] }) => result.checks.filter((c) => !c.ok).map((c) => c.name)


const fields = { name: 'key', rollout: 'rollout' }
const frozen = (): Files =>
  new Map(
    readdirSync(new URL('../../evals/fixture', import.meta.url), { recursive: true, encoding: 'utf8' })
      .filter((path) => path === 'flags.json' || /\.(jsx?|css)$/.test(path))
      .map((path) => [path, source(path)]),
  )

/**
 * Scores an edit as if a run had ended with it and passed the code check. The scorer is the same;
 * only the agent run and the code check are left out, which are slow and have their own tests.
 */
export async function scoreEdit(id: string, change: Change): Promise<{ checks: EvalCheck[] }> {
  const task = cases.find((c) => c.id === id)!
  const before = frozen()
  const after = new Map(before)
  for (const { path, find, replace } of change.edits) {
    const text = after.get(path)!
    if (text.split(find).length !== 2) throw new Error(`Not exactly once in ${path}: ${find}`)
    after.set(path, text.replace(find, () => replace))
  }
  for (const path of change.delete ?? []) after.delete(path)
  after.set('flags.json', readerFor('flags.json').remove(after.get('flags.json')!, [id], fields))
  const finish = { decision: task.expected, reason: 'Because.', diff: 'a diff', check: { ok: true, language: 'javascript' as const, errors: [] } }
  const events = [{ kind: 'tool', name: 'finish', error: null } as RunEvent]
  const records = readerFor('flags.json').read(before.get('flags.json')!, fields)
  return { checks: await score({ case: task, finish, events, before, after, flagFile: 'flags.json', records }) }
}
