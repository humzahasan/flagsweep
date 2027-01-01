import type { Config } from '../config.ts'
import { costOf, ModelError, type Message, type ModelClient, type Reply, type ToolOutput } from '../models/client.ts'
import type { Store } from '../store.ts'
import type { FlagList } from '../types.ts'
import { agentVersion, firstMessage, nudge, systemPrompt } from './prompt.ts'
import { Tools, toolSpecs, type Finish, type ToolResult } from './tools.ts'
import type { Workspace } from './workspace.ts'

/** Milliseconds before one call is stopped. */
export type Timeouts = { model: number; typecheck: number; tool: number }
const defaultTimeouts: Timeouts = { model: 180_000, typecheck: 90_000, tool: 30_000 }

export type AgentInput = {
  runId: string
  flag: string
  list: FlagList
  workspace: Workspace
  model: ModelClient
  config: Config
  store: Store
  timeouts?: Timeouts
}

export const versionOf = (config: Config, model: ModelClient) =>
  agentVersion(systemPrompt(config.staleDays), toolSpecs, model.id)

/**
 * The agent loop: ask the model, run the tools it calls, show it the answers, and repeat until it
 * finishes or meets a limit. Every way out of here is a decision, and a limit is a hand-over.
 */
export async function runAgent(input: AgentInput): Promise<Finish & { failure?: 'provider' }> {
  const { runId, list, workspace, model, config, store } = input
  const { steps: maxSteps, minutes, runCost, checkSeconds } = config.limits
  const timeouts = input.timeouts ?? { ...defaultTimeouts, ...(checkSeconds && { typecheck: checkSeconds * 1000 }) }
  const end = performance.now() + minutes * 60_000
  const left = () => Math.max(0, end - performance.now())
  const outOfTime = `The run reached its time limit of ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} without a decision.`
  const flag = list.flags.find((f) => f.name === input.flag)
  if (!flag) return handOver(`"${input.flag}" is no longer in the code or in the flag file.`)

  const tools = new Tools(flag, list, workspace, config)
  const system = systemPrompt(config.staleDays)
  const messages: Message[] = [{ role: 'user', text: firstMessage(flag.name, list.language) }]
  let steps = 0
  let cost = 0

  while (true) {
    if (steps >= maxSteps) return handOver(`The agent used all ${maxSteps} steps without a decision.`)
    if (!left()) return handOver(outOfTime)
    if (cost >= runCost) return handOver(`The run reached its cost limit of $${runCost.toFixed(2)} without a decision.`)

    const started = performance.now()
    // The shorter limit is the one that ends a call, so it also decides what the person reads.
    const lastCall = left() <= timeouts.model
    let reply: Reply
    try {
      reply = await withTimeout(Math.min(timeouts.model, left()), (signal) => model.next({ system, messages, tools: toolSpecs, signal }))
    } catch (error) {
      const late = error instanceof TimeoutError
      const reason = late
        ? lastCall ? outOfTime : `The model didn't answer within ${seconds(timeouts.model)}.`
        : error instanceof ModelError ? error.message : 'The model call failed. The server log has the details.'
      if (!(late || error instanceof ModelError)) console.error(error)
      store.addEvent(runId, { kind: 'model', name: model.id, step: steps + 1, error: reason, latencyMs: since(started) })
      // A provider that fails or hangs is not the agent's fault, so the evals don't count it. The next flag would meet the same problem, so a sweep pauses.
      return { ...handOver(reason), ...((late && !lastCall) || error instanceof ModelError ? { failure: 'provider' as const } : {}) }
    }
    cost += costOf(model.price, reply)
    store.updateRun(runId, { cost })
    store.addEvent(runId, {
      kind: 'model',
      name: model.id,
      step: steps + 1,
      output: { text: reply.text, calls: reply.toolCalls.map((c) => c.name) },
      tokensIn: reply.tokensIn,
      tokensOut: reply.tokensOut,
      latencyMs: since(started),
    })
    if (reply.stop === 'refusal') return handOver('The model declined to work on this flag.')
    // The cut-off turn may hold half a tool call, and providers reject a history with one of those.
    if (reply.stop === 'length') return handOver("The model's answer was too long and got cut off.")
    messages.push({ role: 'assistant', text: reply.text, toolCalls: reply.toolCalls, raw: reply.raw })

    if (!reply.toolCalls.length) {
      store.updateRun(runId, { steps: ++steps })
      messages.push({ role: 'user', text: nudge })
      continue
    }

    const outputs: ToolOutput[] = []
    for (const call of reply.toolCalls) {
      if (steps >= maxSteps) return handOver(`The agent used all ${maxSteps} steps without a decision.`)
      store.updateRun(runId, { steps: ++steps })
      const checks = call.name === 'run_typecheck' || call.name === 'propose_change'
      const limit = checks ? timeouts.typecheck : timeouts.tool
      const toolStarted = performance.now()
      const lastTool = left() <= limit
      const event = { step: steps, name: call.name, input: call.input }
      let result: ToolResult
      try {
        result = await withTimeout(Math.min(limit, left()), (signal) => tools.call(call.name, call.input, signal))
      } catch (error) {
        const reason = error instanceof TimeoutError
          ? lastTool ? outOfTime : `${inWords[call.name]} took longer than ${seconds(limit)}, so the run was stopped.${checks ? ' For a large app, raise "limits.checkSeconds" in the config.' : ''}`
          : `${inWords[call.name] ?? 'A tool'} failed, so the run was stopped. The server log has the details.`
        if (!(error instanceof TimeoutError)) console.error(error)
        store.addEvent(runId, { ...event, kind: 'tool', error: reason, latencyMs: since(toolStarted) })
        return handOver(reason)
      }
      store.addEvent(runId, {
        ...event,
        kind: result.kind === 'refused' ? 'refusal' : 'tool',
        output: result.kind === 'refused' ? { rule: result.refusal.rule, message: result.refusal.message } : result.output,
        error: result.kind === 'error' ? result.output : null,
        latencyMs: since(toolStarted),
      })
      if (result.kind === 'finish') return result.finish
      outputs.push({ callId: call.id, name: call.name, output: result.output, isError: result.kind !== 'ok' })
    }
    messages.push({ role: 'tool', outputs })
  }
}

/** The tools as a person would name them. */
const inWords: Record<string, string> = {
  list_flags: 'Looking up the flags',
  search_code: 'Searching the code',
  read_file: 'Reading a file',
  propose_change: 'Editing the copy',
  run_typecheck: 'Checking the code',
  finish: 'Finishing the run',
}

/** Ends a run that the agent didn't end itself. */
export const handOver = (reason: string): Finish => ({ decision: 'hand_over', reason, diff: null, check: null, stopped: true })

class TimeoutError extends Error {}

/** Stops waiting after the limit, and tells the work to stop too. */
async function withTimeout<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TimeoutError())
      controller.abort()
    }, ms)
  })
  try {
    return await Promise.race([work(controller.signal), late])
  } finally {
    clearTimeout(timer)
  }
}

const since = (start: number) => Math.round(performance.now() - start)
const seconds = (ms: number) => (ms < 1000 ? `${ms} milliseconds` : `${Math.round(ms / 1000)} seconds`)
