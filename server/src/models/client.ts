// One interface for every model provider. The agent loop only knows this file.

export type ToolSpec = {
  name: string
  description: string
  /** JSON Schema for the input. Always an object with additionalProperties: false. */
  parameters: Record<string, unknown>
}

export type ToolCall = { id: string; name: string; input: unknown }

export type ToolOutput = { callId: string; name: string; output: string; isError: boolean }

/** History only ever grows. Some providers reject a conversation whose earlier turns changed. */
export type Message =
  | { role: 'user'; text: string }
  | {
      role: 'assistant'
      text: string
      toolCalls: ToolCall[]
      /** The provider's own version of this turn. The adapter that made it sends it back unchanged. */
      raw: unknown
    }
  | { role: 'tool'; outputs: ToolOutput[] }

export type Reply = {
  text: string
  toolCalls: ToolCall[]
  tokensIn: number
  tokensOut: number
  raw: unknown
  /** tool: it called tools. end: it stopped. length: it ran out of room. refusal: it declined. */
  stop: 'tool' | 'end' | 'length' | 'refusal'
}

export type ModelRequest = {
  system: string
  messages: readonly Message[]
  tools: readonly ToolSpec[]
  signal: AbortSignal
}

/** Dollars for one million tokens. */
export type Price = { input: number; output: number }

export interface ModelClient {
  /** provider:model, such as "gemini:some-model". */
  readonly id: string
  readonly price: Price
  next(request: ModelRequest): Promise<Reply>
}

export function costOf(price: Price, reply: Pick<Reply, 'tokensIn' | 'tokensOut'>): number {
  return (reply.tokensIn * price.input + reply.tokensOut * price.output) / 1_000_000
}

/** A provider failure with a message that is safe to show and store. It never holds a key. */
export class ModelError extends Error {
  override name = 'ModelError'
  /** How long the provider wants us to wait, when trying again can help. */
  readonly waitMs: number | null

  constructor(message: string, waitMs: number | null = null) {
    super(message)
    this.waitMs = waitMs
  }
}
