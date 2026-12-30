import { setTimeout as wait } from 'node:timers/promises'
import type { FastifyInstance } from 'fastify'
import { describe, expect, test } from 'vitest'
import { ModelError, type ModelClient } from '../src/models/client.ts'
import { patient } from '../src/models/patient.ts'
import { scriptedModel } from '../src/models/scripted.ts'
import type { FlagsView, Run, SweepStatus } from '../src/types.ts'
import { finish, get, git, post, settled, start, sweepEnded as ended } from './helpers.ts'

/** The flags in the small app that need a run. */
const needRun = ['export-csv', 'new-table', 'not-listed', 'old-banner']

/** Leaves every flag alone after one call that costs this much. */
const quick = (dollars = 0): ModelClient => ({ ...scriptedModel(() => finish('leave')), price: { input: dollars * 1000, output: 0 } })

/** Never answers, like a provider that hangs. */
const stuck = (): ModelClient => ({ ...quick(), next: () => new Promise(() => {}) })

const sweepNow = async (app: FastifyInstance) => {
  const response = await post(app, '/api/sweep')
  expect(response.statusCode).toBe(201)
  return ended(app)
}
const flagsOf = async (app: FastifyInstance) => (await get<Run[]>(app, '/api/runs')).map((r) => r.flag).sort()

test('a sweep starts one run for each flag that needs one, and none for the others', async () => {
  const { app } = start({ model: quick() })
  expect((await get<FlagsView>(app, '/api/flags')).sweepable.sort()).toEqual(needRun)

  const sweep = await sweepNow(app)

  expect(sweep).toMatchObject({ state: 'done', costLimit: 5, counts: { left: 4, queued: 0 } })
  expect(await flagsOf(app)).toEqual(needRun)
})

test('three runs at most work at the same time', async () => {
  let now = 0
  let most = 0
  const model = quick()
  const { app } = start({
    model: {
      ...model,
      async next(request) {
        most = Math.max(most, ++now)
        await wait(150)
        now--
        return model.next(request)
      },
    },
  })
  await sweepNow(app)
  expect(most).toBe(3)
})

test('a second click does not start a second sweep', async () => {
  const { app } = start({ model: quick() })
  const codes = (await Promise.all([post(app, '/api/sweep'), post(app, '/api/sweep')])).map((r) => r.statusCode)
  expect(codes.sort()).toEqual([201, 409])
  await ended(app)
  expect(await flagsOf(app)).toEqual(needRun)
})

describe('the cost limit', () => {
  test('pauses the sweep, keeps its queue, and lets a person continue with more', async () => {
    const { app } = start({ model: quick(0.4), config: { limits: { steps: 15, minutes: 10, runCost: 0.5, sweepCost: 1, atOnce: 3 } } })

    const paused = await sweepNow(app)

    // Two runs cost $0.80, and a third could take the sweep past $1.
    expect(paused).toMatchObject({ state: 'paused', note: 'Another run could pass the cost limit of $1.00.', costLimit: 1, nextLimit: 2, counts: { left: 2, queued: 2 } })
    expect(paused.cost).toBeCloseTo(0.8)

    expect((await post(app, '/api/sweep/continue')).json()).toMatchObject({ state: 'running', costLimit: 2, note: null })
    const done = await ended(app)
    expect(done).toMatchObject({ state: 'done', counts: { left: 4, queued: 0 } })
    expect(done.cost).toBeLessThanOrEqual(2)
  })
})

describe('pausing by hand', () => {
  test('keeps the queue, and a queued flag can still be started on its own', async () => {
    const { app } = start({ model: quick(), config: { limits: { steps: 15, minutes: 10, runCost: 0.5, sweepCost: 5, atOnce: 1 } } })
    await post(app, '/api/sweep')
    expect((await post(app, '/api/sweep/pause')).json()).toMatchObject({ state: 'paused' })
    const paused = await ended(app)
    expect(paused.counts).toMatchObject({ left: 1, queued: 3 })
    expect((await post(app, '/api/sweep')).json().error).toMatch(/is paused/)

    const queued = (await get<Run[]>(app, '/api/runs')).find((r) => r.state === 'queued')!
    const single = (await post(app, '/api/runs', { flag: queued.flag })).json<Run>()
    expect(single.id).toBe(queued.id)
    expect((await settled(app, single.id)).run.state).toBe('left')
    expect((await ended(app)).counts).toMatchObject({ left: 2, queued: 2 })

    // There was still money left, so continuing doesn't raise the limit.
    expect((await post(app, '/api/sweep/continue')).json()).toMatchObject({ state: 'running', costLimit: 5 })
    expect(await ended(app)).toMatchObject({ state: 'done', counts: { left: 4 } })
    expect((await post(app, '/api/sweep/pause')).statusCode).toBe(409)
    expect((await post(app, '/api/sweep/continue')).statusCode).toBe(409)
  })
})

test('after a restart the sweep is paused, and only the runs that had started are handed over', async () => {
  const first = start({ model: stuck() })
  await post(first.app, '/api/sweep')

  const { app } = start({ target: first.target, store: first.store, model: quick() })

  expect(await get(app, '/api/sweep')).toMatchObject({ state: 'paused', note: 'The server restarted.', counts: { handed: 3, queued: 1 } })
  await post(app, '/api/sweep/continue')
  expect(await ended(app)).toMatchObject({ state: 'done', counts: { handed: 3, left: 1 } })
})

test('a sweep leaves out flags that a person already answered', async () => {
  const { app, store } = start({ model: quick() })
  for (const [flag, state] of [['new-table', 'approved'], ['old-banner', 'rejected'], ['export-csv', 'review']] as const) {
    store.move(store.createRun({ flag }).id, ['queued'], state)
  }
  expect((await sweepNow(app)).counts.left).toBe(1)
  expect((await get<Run[]>(app, '/api/runs')).find((r) => r.state === 'left')!.flag).toBe('not-listed')
})

test('a sweep asks again only when the code changed or the run was stopped', async () => {
  let broken = 'old-banner'
  const model = quick()
  const { app, target } = start({
    git: true,
    model: {
      ...model,
      async next(request) {
        if ((request.messages[0] as { text: string }).text.includes(`"${broken}"`)) throw new ModelError('The model is busy.')
        return model.next(request)
      },
    },
  })
  await sweepNow(app)
  while ((await get<SweepStatus>(app, '/api/sweep')).state === 'paused') {
    await post(app, '/api/sweep/continue')
    await ended(app)
  }
  const sweepable = async () => (await get<FlagsView>(app, '/api/flags')).sweepable.sort()
  expect(await sweepable()).toEqual(['old-banner'])

  broken = ''
  await sweepNow(app)
  expect(await sweepable()).toEqual([])

  git(target, 'commit', '-q', '--allow-empty', '-m', 'New code')
  expect(await sweepable()).toEqual(needRun)
})

test('a provider error pauses the sweep, so the other flags do not fail the same way', async () => {
  const { app } = start({
    model: { ...quick(), next: async () => { throw new ModelError('The API key was not accepted.') } },
    config: { limits: { steps: 15, minutes: 10, runCost: 0.5, sweepCost: 5, atOnce: 1 } },
  })
  expect(await sweepNow(app)).toMatchObject({ state: 'paused', note: 'The API key was not accepted.', counts: { handed: 1, queued: 3 } })
})

test('a provider that hangs pauses the sweep too', async () => {
  const { app } = start({
    model: stuck(),
    timeouts: { model: 20, tool: 5000, typecheck: 5000 },
    config: { limits: { steps: 15, minutes: 10, runCost: 0.5, sweepCost: 5, atOnce: 1 } },
  })
  expect(await sweepNow(app)).toMatchObject({ state: 'paused', note: "The model didn't answer within 20 milliseconds.", counts: { handed: 1, queued: 3 } })
})

test('a sweep waits when the provider says to slow down, and then goes on', async () => {
  let calls = 0
  const model = quick()
  // Every second call comes too fast.
  const busy: ModelClient = { ...model, next: (request) => (++calls % 2 ? Promise.reject(new ModelError('Too fast.', 20)) : model.next(request)) }
  expect(await sweepNow(start({ model: patient(busy) }).app)).toMatchObject({ state: 'done', counts: { left: 4 } })

  const closed: ModelClient = { ...model, next: () => Promise.reject(new ModelError('Too fast.', 200_000)) }
  expect(await sweepNow(start({ model: patient(closed) }).app)).toMatchObject({ state: 'paused', note: 'Too fast.' })
})

test('a sweep with nothing to do, or without a model, says so', async () => {
  const empty = start({ model: quick(), files: { 'flags.json': '{ "flags": [] }', 'src/a.js': '' } })
  expect((await post(empty.app, '/api/sweep')).json()).toEqual({ error: 'No flag needs a run right now.' })
  expect(await get(empty.app, '/api/sweep')).toBe(null)

  const { app } = start({ model: null, modelProblem: 'GEMINI_API_KEY is not set' })
  const response = await post(app, '/api/sweep')
  expect([response.statusCode, response.json().error]).toEqual([409, 'GEMINI_API_KEY is not set'])
})
