import type { ModelClient, ModelRequest, Reply, ToolCall } from './client.ts'

export type ScriptStep =
  | { call: string; input?: unknown }
  | { calls: { call: string; input?: unknown }[] }
  | { say: string }
  | { stop: 'length' | 'refusal' }
  | { fail: Error }

export type Script = ScriptStep[] | ((request: ModelRequest, turn: number) => ScriptStep)

/** Plays fixed replies, so tests and demos need no API key. */
export function scriptedModel(script: Script, id = 'scripted:test'): ModelClient {
  let turn = 0
  let nextId = 0
  const toCall = (c: { call: string; input?: unknown }): ToolCall => ({
    id: `call_${++nextId}`,
    name: c.call,
    input: c.input ?? {},
  })
  return {
    id,
    price: { input: 1, output: 1 },
    async next(request): Promise<Reply> {
      const step = Array.isArray(script) ? script[turn] : script(request, turn)
      turn++
      if (!step) throw new Error(`The script has no reply for turn ${turn}`)
      if ('fail' in step) throw step.fail
      const base = { text: '', toolCalls: [], tokensIn: 1000, tokensOut: 100, raw: null }
      if ('say' in step) return { ...base, text: step.say, stop: 'end' }
      if ('stop' in step) return { ...base, stop: step.stop }
      const toolCalls = 'calls' in step ? step.calls.map(toCall) : [toCall(step)]
      return { ...base, toolCalls, stop: 'tool' }
    },
  }
}
