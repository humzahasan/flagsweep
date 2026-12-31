import { randomUUID } from 'node:crypto'
import OpenAI from 'openai'
import { ModelError, type Message, type ModelClient, type ModelRequest, type Reply } from './client.ts'
import { modelError, toolInput, type AdapterOptions } from './shared.ts'

// Chat Completions rather than the Responses API, because other servers that follow the OpenAI format support it.
type Params = OpenAI.Chat.ChatCompletionCreateParamsNonStreaming

function toMessages(system: string, messages: readonly Message[]): Params['messages'] {
  const sent: Params['messages'] = [{ role: 'system', content: system }]
  for (const message of messages) {
    if (message.role === 'user') sent.push({ role: 'user', content: message.text })
    else if (message.role === 'assistant') sent.push(message.raw as OpenAI.Chat.ChatCompletionMessageParam)
    else
      for (const { callId, output, isError } of message.outputs)
        // The format has no error field.
        sent.push({ role: 'tool', tool_call_id: callId, content: isError ? `Error: ${output}` : output })
  }
  return sent
}

function toReply(completion: OpenAI.Chat.ChatCompletion): Reply {
  const choice = completion.choices?.[0]
  if (!choice?.message) throw new ModelError('The answer was not in the OpenAI format. Check OPENAI_BASE_URL in .env.')
  // Some servers send no ids. The id is written into the turn we send back, so the results match it.
  for (const call of choice.message.tool_calls ?? []) call.id ||= `call_${randomUUID()}`
  const calls = (choice.message.tool_calls ?? []).flatMap((call) =>
    'function' in call ? [{ id: call.id, name: call.function.name, input: toolInput(call.function.arguments) }] : [],
  )
  const reason = choice.finish_reason
  const stop =
    reason === 'length' ? 'length' : reason === 'content_filter' || choice.message.refusal ? 'refusal' : calls.length ? 'tool' : 'end'
  const usage = completion.usage
  const tokensIn = usage?.prompt_tokens ?? 0
  return {
    text: choice.message.content || choice.message.refusal || '',
    toolCalls: stop === 'tool' ? calls : [],
    tokensIn,
    // Some servers leave thinking out of completion_tokens but count it in the total.
    tokensOut: Math.max(usage?.completion_tokens ?? 0, (usage?.total_tokens ?? 0) - tokensIn),
    raw: choice.message,
    stop,
  }
}

/** Google's server for this format puts an error in a list, where the SDK doesn't look for it. */
const plainErrors: typeof fetch = async (...request) => {
  const response = await fetch(...request)
  if (response.ok) return response
  const text = await response.text()
  return new Response(text.replace(/^\s*\[([\s\S]*)\]\s*$/, '$1'), response)
}

export function openaiModel({ model, apiKey, price, baseUrl }: AdapterOptions): ModelClient {
  const client = new OpenAI({ apiKey, baseURL: baseUrl, fetch: plainErrors })
  // Another server is named by its address, so the person knows which one failed.
  const provider = baseUrl ? new URL(baseUrl).host : 'OpenAI'
  // Some OpenAI models refuse tools here unless reasoning is off. We learn that from the first refusal.
  let noReasoning = false
  return {
    id: `openai:${model}`,
    price,
    async next({ system, messages, tools, signal }: ModelRequest) {
      const create = () =>
        client.chat.completions.create(
          {
            model,
            messages: toMessages(system, messages),
            tools: tools.map((tool) => ({
              type: 'function',
              function: { name: tool.name, description: tool.description, parameters: tool.parameters },
            })),
            ...(noReasoning && { reasoning_effort: 'none' }),
          },
          { signal },
        )
      try {
        const completion = await create().catch((error: unknown) => {
          if (noReasoning || !needsNoReasoning(error)) throw error
          noReasoning = true
          return create()
        })
        return toReply(completion)
      } catch (error) {
        if (signal.aborted || error instanceof ModelError) throw error
        if (needsNoReasoning(error))
          throw new ModelError(`${model} cannot use tools through Chat Completions. Choose another model.`)
        const api = error instanceof OpenAI.APIError ? error : null
        throw modelError({
          provider,
          model,
          keyName: 'OPENAI_API_KEY',
          status: api?.status,
          detail: `${api?.code} ${(error as Error).message}`,
          retryAfter: api?.headers?.get('retry-after'),
          unreachable: error instanceof OpenAI.APIConnectionError,
        })
      }
    },
  }
}

const needsNoReasoning = (error: unknown) =>
  error instanceof OpenAI.APIError && error.status === 400 && error.message.includes('reasoning_effort')
