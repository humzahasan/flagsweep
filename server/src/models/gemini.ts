import { randomUUID } from 'node:crypto'
import { ApiError, GoogleGenAI, type Content, type GenerateContentResponse } from '@google/genai'
import type { Message, ModelClient, ModelRequest, Reply } from './client.ts'
import { modelError, toolInput, type AdapterOptions } from './shared.ts'

/** Marks an id we made up. The model never saw it, so it is not sent back. */
const OURS = 'local_'

const refusals = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION'])

function toContents(messages: readonly Message[]): Content[] {
  return messages.flatMap((message): Content[] => {
    if (message.role === 'user') return [{ role: 'user', parts: [{ text: message.text }] }]
    // As received, because the thought signatures inside must come back untouched. An empty turn can't be sent.
    if (message.role === 'assistant') return (message.raw as Content | null)?.parts?.length ? [message.raw as Content] : []
    const parts = message.outputs.map(({ callId, name, output, isError }) => ({
      functionResponse: {
        ...(!callId.startsWith(OURS) && { id: callId }),
        name,
        response: isError ? { error: output } : { output },
      },
    }))
    return [{ role: 'user', parts }]
  })
}

function toReply(response: GenerateContentResponse): Reply {
  const candidate = response.candidates?.[0]
  const parts = candidate?.content?.parts ?? []
  const calls = parts.flatMap(({ functionCall }) =>
    functionCall?.name
      ? [{ id: functionCall.id || OURS + randomUUID(), name: functionCall.name, input: toolInput(functionCall.args ?? {}) }]
      : [],
  )
  const finish = String(candidate?.finishReason)
  const stop = !candidate || refusals.has(finish) ? 'refusal' : finish === 'MAX_TOKENS' ? 'length' : calls.length ? 'tool' : 'end'
  const usage = response.usageMetadata
  return {
    text: parts.flatMap((part) => (part.text && !part.thought ? [part.text] : [])).join(''),
    toolCalls: stop === 'tool' ? calls : [],
    tokensIn: (usage?.promptTokenCount ?? 0) + (usage?.toolUsePromptTokenCount ?? 0),
    // Thinking is billed as output but counted apart from the answer.
    tokensOut: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
    raw: candidate?.content ?? null,
    stop,
  }
}

/** retryDelay is in seconds. Tests shorten it. */
export function geminiModel({ model, apiKey, price, baseUrl, retryDelay }: AdapterOptions & { retryDelay?: number }): ModelClient {
  // This SDK only retries when asked to.
  const client = new GoogleGenAI({
    apiKey,
    vertexai: false,
    httpOptions: { baseUrl, retryOptions: { attempts: 3, initialDelay: retryDelay, maxDelay: 30 } },
  })
  return {
    id: `gemini:${model}`,
    price,
    async next({ system, messages, tools, signal }: ModelRequest) {
      try {
        const response = await client.models.generateContent({
          model,
          contents: toContents(messages),
          config: {
            systemInstruction: system,
            tools: [
              {
                functionDeclarations: tools.map((tool) => ({
                  name: tool.name,
                  description: tool.description,
                  parametersJsonSchema: tool.parameters,
                })),
              },
            ],
            abortSignal: signal,
          },
        })
        return toReply(response)
      } catch (error) {
        if (signal.aborted) throw error
        const status = error instanceof ApiError ? error.status : undefined
        throw modelError({
          provider: 'Google',
          model,
          keyName: 'GEMINI_API_KEY',
          status,
          detail: (error as Error).message,
          // fetch reports a connection that failed as a TypeError.
          unreachable: error instanceof TypeError,
        })
      }
    },
  }
}
