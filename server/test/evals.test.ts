import { describe, expect, test } from 'vitest'
import { ModelError } from '../src/models/client.ts'
import { scriptedModel } from '../src/models/scripted.ts'
import { Store } from '../src/store.ts'
import type { EvalReport, RunDetail } from '../src/types.ts'
import { evalsDone } from './evals-helpers.ts'
import { answering, correct, type Answer } from './evals-solutions.ts'
import { get, post, start } from './helpers.ts'

/** Every case leaves its flag, so no try has code to check and a whole eval takes seconds. */
const leaving = Object.fromEntries(Object.keys(correct).map((id) => [id, { decision: 'leave' } as Answer]))
const limits = (change: object = {}) => ({ limits: { steps: 15, minutes: 10, runCost: 0.5, sweepCost: 5, atOnce: 3, ...change } })

describe('the evals', () => {
  test('run twelve cases three times each, once, and keep the results', async () => {
    const store = new Store(':memory:')
    const { app } = start({ store, model: answering(leaving), config: limits() })

    const before = await get<EvalReport>(app, '/api/evals')
    expect(before.cases.map((c) => c.level)).toHaveLength(12)
    expect(before).toMatchObject({ versions: [], running: false, stopped: null, next: { runs: 36, model: 'scripted:test', costLimit: 5 } })

    const started = await post(app, '/api/evals')
    expect([started.statusCode, started.json().running]).toEqual([202, true])
    expect((await post(app, '/api/evals')).json()).toEqual({ error: 'The evals are already running. Wait for them to finish.' })

    const report = await evalsDone(app)
    const [version] = report.versions
    expect(version).toMatchObject({ agentVersion: before.next!.agentVersion, model: 'scripted:test', complete: true })
    expect(version!.tries).toHaveLength(36)
    expect(version!.tries.filter((t) => t.passed).map((t) => t.caseId).sort()).toEqual(
      ['live-updates', 'quick-filters', 'remote-images', 'row-virtualization'].flatMap((id) => [id, id, id]),
    )
    expect(version!.cost).toBeGreaterThan(0)
    expect(report).toMatchObject({ stopped: null, next: { runs: 0 } })
    expect((await post(app, '/api/evals')).json().error).toContain('already has its three tries')

    // The tries open in the normal run page, and stay out of the run list.
    const { run } = await get<RunDetail>(app, `/api/runs/${version!.tries[0]!.runId}`)
    expect(run.kind).toBe('eval')
    expect(await get(app, '/api/runs')).toEqual([])

    // Another model is another version, next to the first.
    const other = start({ store, model: answering(leaving, 'scripted:other'), config: limits() })
    await post(other.app, '/api/evals')
    const both = await evalsDone(other.app)
    expect(both.versions.map((v) => v.model)).toEqual(['scripted:other', 'scripted:test'])
  }, 60_000)

  test('stop at the cost limit, and say so', async () => {
    const { app } = start({ model: answering(leaving), config: limits({ sweepCost: 0.01, atOnce: 1 }) })
    await post(app, '/api/evals')
    const report = await evalsDone(app)
    // Each try costs $0.0011, so the tenth takes the total past one cent.
    expect(report.versions[0]!.tries).toHaveLength(10)
    expect(report.stopped).toMatchObject({ by: 'cost', reason: expect.stringContaining('cost limit of $0.01') })
    const again = await post(app, '/api/evals')
    expect([again.statusCode, again.json().error]).toEqual([409, report.stopped!.reason])
  })

  test('do not count a try that the provider stopped, and run only what is missing next time', async () => {
    const store = new Store(':memory:')
    const works = answering(leaving)
    let calls = 0
    const flaky = { ...works, next: (request: Parameters<typeof works.next>[0]) => (++calls > 4 ? Promise.reject(new ModelError('The provider has no credit left.')) : works.next(request)) }
    const first = start({ store, model: flaky, config: limits({ atOnce: 1 }) })
    await post(first.app, '/api/evals')
    const report = await evalsDone(first.app)
    expect(report.stopped).toEqual({ by: 'provider', reason: 'The provider has no credit left.' })
    expect(report.versions[0]!.tries).toHaveLength(4)
    expect(calls).toBe(5)

    const second = start({ store, model: works, config: limits() })
    expect((await get<EvalReport>(second.app, '/api/evals')).next!.runs).toBe(32)
    await post(second.app, '/api/evals')
    expect((await evalsDone(second.app)).versions[0]!.complete).toBe(true)
  }, 60_000)

  test('show the version even when the provider stopped the very first try', async () => {
    const { app } = start({ model: scriptedModel(() => ({ fail: new ModelError('Google did not accept the API key.') })) })
    await post(app, '/api/evals')
    const report = await evalsDone(app)
    expect(report).toMatchObject({ stopped: { by: 'provider' }, versions: [{ tries: [], complete: false }], next: { runs: 36 } })
  })

  test('need a model', async () => {
    const { app } = start({ model: null, modelProblem: 'Add a key.' })
    const response = await post(app, '/api/evals')
    expect([response.statusCode, response.json()]).toEqual([409, { error: 'Add a key.' }])
    expect((await get<EvalReport>(app, '/api/evals')).next).toBeNull()
  })
})
