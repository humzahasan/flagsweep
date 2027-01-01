import { describe, expect, test } from 'vitest'
import { ModelError, type ModelRequest } from '../src/models/client.ts'
import type { ScriptStep } from '../src/models/scripted.ts'
import { Store } from '../src/store.ts'
import type { Run } from '../src/types.ts'
import { finish, get, goodRun, post, runFlag, start } from './helpers.ts'

describe('a run that cannot finish goes to a person', () => {
  test.each<[string, Parameters<typeof start>[0], string]>([
    ['after 15 steps', { script: () => ({ call: 'list_flags' }) }, 'used all 15 steps'],
    ['at the cost limit', { script: () => ({ call: 'list_flags' }), config: { limits: { steps: 15, minutes: 10, runCost: 0.002, sweepCost: 5, atOnce: 3 } } }, 'cost limit of $0.00'],
    ['when the provider fails', { script: [{ fail: new ModelError('Google did not accept the API key.') }] }, 'did not accept the API key'],
    ['when the model declines', { script: [{ stop: 'refusal' }] }, 'declined'],
    ['when the answer is cut off', { script: [{ stop: 'length' }] }, 'cut off'],
    ['when a check is slower than the config allows', { script: goodRun, config: { limits: { steps: 15, minutes: 10, runCost: 0.5, sweepCost: 5, atOnce: 3, checkSeconds: 0.001 } } }, 'Editing the copy took longer than 1 milliseconds, so the run was stopped. For a large app, raise "limits.checkSeconds" in the config'],
    ['when a tool is too slow', { script: goodRun, timeouts: { model: 5000, tool: 5000, typecheck: 1 } }, 'Editing the copy took longer than 1 milliseconds'],
  ])('%s', async (_, options, reason) => {
    const { run } = await runFlag(start(options).app, 'new-table')
    expect(run).toMatchObject({ state: 'handed', decision: 'hand_over', diff: null })
    expect(run.reason).toContain(reason)
    expect(run.steps).toBeLessThanOrEqual(15)
  })

  test('when the model is too slow, and the call is stopped', async () => {
    let stopped = false
    const next = ({ signal }: ModelRequest) => new Promise<never>(() => signal.addEventListener('abort', () => (stopped = true)))
    const model = { id: 'slow:1', price: { input: 1, output: 1 }, next }
    const { run } = await runFlag(start({ model, timeouts: { model: 20, tool: 5000, typecheck: 5000 } }).app, 'new-table')
    expect(run.reason).toContain("didn't answer within 20 milliseconds")
    expect(stopped).toBe(true)
  })

  test('at its time limit, even if the model is still answering', async () => {
    const model = { id: 'slow:1', price: { input: 1, output: 1 }, next: () => new Promise<never>(() => {}) }
    const limits = { steps: 15, minutes: 0.0005, runCost: 0.5, sweepCost: 5, atOnce: 3 }
    const { run } = await runFlag(start({ model, config: { limits } }).app, 'new-table')
    expect(run).toMatchObject({ state: 'handed', reason: 'The run reached its time limit of 0.0005 minutes without a decision.' })
  })

  test('when the server restarts in the middle', async () => {
    const store = new Store(':memory:')
    const never = { id: 'slow:1', price: { input: 1, output: 1 }, next: () => new Promise<never>(() => {}) }
    const { id } = (await post(start({ store, model: never }).app, '/api/runs', { flag: 'new-table' })).json<Run>()
    const { run } = await get<{ run: Run }>(start({ store }).app, `/api/runs/${id}`)
    expect(run).toMatchObject({ state: 'handed', reason: expect.stringContaining('server stopped') })
  })
})

test('a reply without a tool call costs a step and gets a reminder', async () => {
  const seen: string[] = []
  const script = (request: ModelRequest, turn: number): ScriptStep => {
    const last = request.messages.at(-1)!
    if (last.role === 'user') seen.push(last.text)
    return turn === 0 ? { say: 'Let me think.' } : finish('hand_over')
  }
  const { run } = await runFlag(start({ script }).app, 'new-table')
  expect(seen[1]).toContain('no tool call')
  expect(run.steps).toBe(2)
})
