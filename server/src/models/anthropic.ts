import Anthropic from '@anthropic-ai/sdk'
import type { Message, ModelClient, ModelRequest, Reply } from './client.ts'
import { modelError, toolInput, type AdapterOptions } from './shared.ts'

function toMessages(messages: readonly Message[]): Anthropic.MessageParam[] {
  return messages.flatMap((message): Anthropic.MessageParam[] => {
    if (message.role === 'user') return [{ role: 'user', content: message.text }]
    if (message.role === 'assistant') {
      // Thinking blocks must come back unchanged. An empty turn can't be sent.
      const content = message.raw as Anthropic.ContentBlockParam[]
      return content.length ? [{ role: 'assistant', content }] : []
    }
    const content = message.outputs.map(({ callId, output, isError }) => ({
      type: 'tool_result' as const,
      tool_use_id: callId,
      content: output,
      is_error: isError,
    }))
    return [{ role: 'user', content }]
  })
}

function toReply(message: Anthropic.Message): Reply {
  const reason = message.stop_reason
  const stop =
    reason === 'tool_use' ? 'tool' : reason === 'refusal' ? 'refusal' : reason === 'max_tokens' || reason === 'model_context_window_exceeded' ? 'length' : 'end'
  const { usage } = message
  return {
    text: message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join(''),
    // A call cut off by the length limit or a refusal can look complete, so only "tool_use" counts.
    toolCalls:
      stop === 'tool'
        ? message.content.flatMap((block) => (block.type === 'tool_use' ? [{ id: block.id, name: block.name, input: toolInput(block.input) }] : []))
        : [],
    tokensIn: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
    tokensOut: usage.output_tokens,
    // The API only takes an object as the input of an earlier call.
    raw: message.content.map((block) => {
      if (block.type !== 'tool_use') return block
      const input = toolInput(block.input)
      return typeof input === 'string' ? { ...block, input: { INVALID_JSON: input } } : block
    }),
    stop,
  }
}

/** A failure in the middle of a stream has a type but no status. */
const streamStatus: Record<string, number> = { billing_error: 402, rate_limit_error: 429, api_error: 500, overloaded_error: 529 }

export function anthropicModel({ model, apiKey, price, baseUrl }: AdapterOptions): ModelClient {
  const client = new Anthropic({ apiKey, authToken: null, baseURL: baseUrl })
  return {
    id: `anthropic:${model}`,
    price,
    async next({ system, messages, tools, signal }: ModelRequest) {
      try {
        // No prompt caching and no server-side fallback: a run is billed and scored as the one model it names.
        const stream = client.messages.stream(
          {
            model,
            max_tokens: 32000,
            system,
            messages: toMessages(messages),
            tools: tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              input_schema: tool.parameters as Anthropic.Tool.InputSchema,
            })),
            tool_choice: { type: 'auto' },
            thinking: { type: 'adaptive' },
            output_config: { effort: 'medium' },
          },
          { signal },
        )
        return toReply(await stream.finalMessage())
      } catch (error) {
        if (signal.aborted) throw error
        const api = error instanceof Anthropic.APIError ? error : null
        throw modelError({
          provider: 'Anthropic',
          model,
          keyName: 'ANTHROPIC_API_KEY',
          status: api?.status ?? streamStatus[api?.type ?? ''],
          detail: `${api?.type} ${(error as Error).message}`,
          retryAfter: api?.headers?.get('retry-after'),
          unreachable: error instanceof Anthropic.APIConnectionError,
        })
      }
    },
  }
}
