import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { anthropicModel } from '../src/models/anthropic.ts'
import { ModelError, type Message, type ModelClient, type ModelRequest, type ToolSpec } from '../src/models/client.ts'
import { geminiModel } from '../src/models/gemini.ts'
import { openaiModel } from '../src/models/openai.ts'
import { fakeServer, type Answer } from './models-fake.ts'

const KEY = 'sk-fake-key-123456'
const price = { input: 1, output: 2 }
const tools: ToolSpec[] = [
  {
    name: 'read_file',
    description: 'Read a file',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
  },
]
const ask: Message = { role: 'user', text: 'Look at the flag' }

/** What the model says, before it is written in one provider's format. */
type Turn = { text?: string; calls?: { name: string; input: unknown }[]; stop: 'tool' | 'end' | 'length' | 'refusal' }

type Provider = {
  name: string
  /** What error messages call it, when that is not its name. */
  calledAt?: (url: string) => string
  make: (baseUrl: string) => ModelClient
  reply: (turn: Turn) => Answer
  error: (status: number, message: string, code?: string) => Answer
  /** What the first request must look like. */
  checkFirst: (body: any, path: string) => void
  /** The earlier turn and the tool results in the second request. */
  sentBack: (body: any) => unknown[]
  expectedBack: (raw: unknown, calls: { id: string }[]) => unknown[]
  /** A broken set of arguments, as this provider can send it. */
  badInput: unknown
  unknownKey: Answer
  noCredit: Answer
}


const gemini: Provider = {
  name: 'Google',
  make: (baseUrl) => geminiModel({ model: 'gemini-test', apiKey: KEY, price, baseUrl, retryDelay: 0.001 }),
  reply: ({ text, calls = [], stop }) => ({
    body: {
      candidates: [
        {
          content: {
            role: 'model',
            parts: [
              { text: 'thinking it over', thought: true },
              ...(text ? [{ text, thoughtSignature: 'c2lnLXRleHQ=' }] : []),
              ...calls.map((c, i) => ({
                functionCall: { id: `fc_${i + 1}`, name: c.name, args: c.input },
                ...(i === 0 ? { thoughtSignature: 'c2lnLWNhbGw=' } : {}),
              })),
            ],
          },
          finishReason: { tool: 'STOP', end: 'STOP', length: 'MAX_TOKENS', refusal: 'SAFETY' }[stop],
        },
      ],
      usageMetadata: { promptTokenCount: 120, cachedContentTokenCount: 100, candidatesTokenCount: 30, thoughtsTokenCount: 12, totalTokenCount: 162 },
    },
  }),
  error: (status, message, code) => ({ status, body: { error: { code: status, message, status: code ?? 'ERROR' } } }),
  checkFirst: (body, path) => {
    expect(path).toContain('/models/gemini-test:generateContent')
    expect(body.systemInstruction.parts).toEqual([{ text: 'You remove flags' }])
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'Look at the flag' }] }])
    expect(body.tools).toEqual([
      { functionDeclarations: [{ name: 'read_file', description: 'Read a file', parametersJsonSchema: tools[0]!.parameters }] },
    ])
  },
  sentBack: (body) => body.contents.slice(1),
  expectedBack: (raw, calls) => [
    raw,
    {
      role: 'user',
      parts: [
        { functionResponse: { id: calls[0]!.id, name: 'read_file', response: { output: 'contents of a' } } },
        { functionResponse: { id: calls[1]!.id, name: 'read_file', response: { error: 'No such file' } } },
      ],
    },
  ],
  badInput: 'not json {',
  unknownKey: { status: 400, body: { error: { code: 400, status: 'INVALID_ARGUMENT', message: `API key not valid: ${KEY}`, details: [{ reason: 'API_KEY_INVALID' }] } } },
  noCredit: { status: 429, body: { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Your prepayment credits are depleted.' } } },
}

const openai: Provider = {
  name: 'OpenAI',
  calledAt: (url) => new URL(url).host,
  make: (baseUrl) => openaiModel({ model: 'gpt-test', apiKey: KEY, price, baseUrl }),
  reply: ({ text, calls = [], stop }) => ({
    body: {
      id: 'chatcmpl-1',
      object: 'chat.completion',
      created: 0,
      model: 'gpt-test',
      choices: [
        {
          index: 0,
          finish_reason: { tool: 'tool_calls', end: 'stop', length: 'length', refusal: 'content_filter' }[stop],
          message: {
            role: 'assistant',
            content: text ?? null,
            refusal: null,
            ...(calls.length && {
              tool_calls: calls.map((c, i) => ({
                id: `call_${i + 1}`,
                type: 'function',
                function: { name: c.name, arguments: typeof c.input === 'string' ? c.input : JSON.stringify(c.input) },
              })),
            }),
          },
        },
      ],
      usage: { prompt_tokens: 120, completion_tokens: 42, total_tokens: 162, prompt_tokens_details: { cached_tokens: 100 } },
    },
  }),
  error: (status, message, code) => ({ status, headers: { 'retry-after-ms': '1' }, body: { error: { message, type: 'error', code: code ?? null } } }),
  checkFirst: (body, path) => {
    expect(path).toBe('/chat/completions')
    expect(body).toEqual({
      model: 'gpt-test',
      messages: [
        { role: 'system', content: 'You remove flags' },
        { role: 'user', content: 'Look at the flag' },
      ],
      tools: [{ type: 'function', function: { name: 'read_file', description: 'Read a file', parameters: tools[0]!.parameters } }],
    })
  },
  sentBack: (body) => body.messages.slice(2),
  expectedBack: (raw) => [
    raw,
    { role: 'tool', tool_call_id: 'call_1', content: 'contents of a' },
    { role: 'tool', tool_call_id: 'call_2', content: 'Error: No such file' },
  ],
  badInput: 'not json {',
  unknownKey: { status: 401, body: { error: { message: `Incorrect API key provided: ${KEY}`, code: 'invalid_api_key' } } },
  noCredit: { status: 429, headers: { 'retry-after-ms': '1' }, body: { error: { message: 'You exceeded your current quota.', code: 'insufficient_quota' } } },
}

const anthropic: Provider = {
  name: 'Anthropic',
  make: (baseUrl) => anthropicModel({ model: 'claude-test', apiKey: KEY, price, baseUrl }),
  reply: ({ text, calls = [], stop }) => {
    const blocks = [
      { start: { type: 'thinking', thinking: '', signature: '' }, deltas: [{ type: 'signature_delta', signature: 'c2ln' }] },
      ...(text ? [{ start: { type: 'text', text: '' }, deltas: [{ type: 'text_delta', text }] }] : []),
      ...calls.map((c, i) => ({
        start: { type: 'tool_use', id: `toolu_${i + 1}`, name: c.name, input: {} },
        deltas: [{ type: 'input_json_delta', partial_json: JSON.stringify(c.input) }],
      })),
    ]
    const usage = { input_tokens: 15, cache_creation_input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 1 }
    return {
      sse: [
        { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-test', content: [], stop_reason: null, stop_sequence: null, usage } },
        ...blocks.flatMap((block, index) => [
          { type: 'content_block_start', index, content_block: block.start },
          ...block.deltas.map((delta) => ({ type: 'content_block_delta', index, delta })),
          { type: 'content_block_stop', index },
        ]),
        {
          type: 'message_delta',
          delta: { stop_reason: { tool: 'tool_use', end: 'end_turn', length: 'max_tokens', refusal: 'refusal' }[stop], stop_sequence: null },
          usage: { output_tokens: 42 },
        },
        { type: 'message_stop' },
      ],
    }
  },
  error: (status, message, code) => ({ status, headers: { 'retry-after-ms': '1' }, body: { type: 'error', error: { type: code ?? 'api_error', message } } }),
  checkFirst: (body, path) => {
    expect(path).toBe('/v1/messages')
    expect(body).toEqual({
      model: 'claude-test',
      max_tokens: 32000,
      stream: true,
      system: 'You remove flags',
      messages: [{ role: 'user', content: 'Look at the flag' }],
      tools: [{ name: 'read_file', description: 'Read a file', input_schema: tools[0]!.parameters }],
      tool_choice: { type: 'auto' },
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
    })
  },
  sentBack: (body) => body.messages.slice(1),
  expectedBack: (raw) => [
    { role: 'assistant', content: raw },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'toolu_1', content: 'contents of a', is_error: false },
        { type: 'tool_result', tool_use_id: 'toolu_2', content: 'No such file', is_error: true },
      ],
    },
  ],
  // The API checks tool input itself, so the worst it sends is JSON that is not an object.
  badInput: ['not', 'an', 'object'],
  unknownKey: { status: 401, body: { type: 'error', error: { type: 'authentication_error', message: `invalid x-api-key ${KEY}` } } },
  noCredit: { status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the API.' } } },
}

let fake: Awaited<ReturnType<typeof fakeServer>>
beforeAll(async () => void (fake = await fakeServer()))
afterAll(() => fake.close())
beforeEach(() => void (fake.requests.length = 0))

describe.each([gemini, openai, anthropic])('$name adapter', (provider) => {
  const next = (messages: Message[] = [ask], signal = new AbortController().signal) => {
    const request: ModelRequest = { system: 'You remove flags', messages, tools, signal }
    return provider.make(fake.url).next(request)
  }
  const assistant = (reply: Awaited<ReturnType<typeof next>>): Message => ({
    role: 'assistant',
    text: reply.text,
    toolCalls: reply.toolCalls,
    raw: reply.raw,
  })
  const a = { name: 'read_file', input: { path: 'a.js' } }
  const b = { name: 'read_file', input: { path: 'b.js' } }

  test('sends the first turn and reads a tool call', async () => {
    fake.answer(provider.reply({ calls: [a], stop: 'tool' }))
    const reply = await next()
    provider.checkFirst(fake.requests[0]!.body, fake.requests[0]!.path)
    expect(reply).toMatchObject({ text: '', stop: 'tool', toolCalls: [a] })
    expect(reply.toolCalls[0]!.id).toBeTruthy()
  })

  test('sends the earlier turn back unchanged, with one result for each of two calls', async () => {
    fake.answer(provider.reply({ text: 'Reading both', calls: [a, b], stop: 'tool' }), provider.reply({ text: 'Done', stop: 'end' }))
    const first = await next()
    expect(first).toMatchObject({ text: 'Reading both', toolCalls: [a, b] })
    const [one, two] = first.toolCalls
    const results: Message = {
      role: 'tool',
      outputs: [
        { callId: one!.id, name: one!.name, output: 'contents of a', isError: false },
        { callId: two!.id, name: two!.name, output: 'No such file', isError: true },
      ],
    }
    const second = await next([ask, assistant(first), results])
    expect(provider.sentBack(fake.requests[1]!.body)).toEqual(provider.expectedBack(first.raw, first.toolCalls))
    expect(second).toMatchObject({ text: 'Done', stop: 'end', toolCalls: [] })
  })

  test('counts cached input and thinking', async () => {
    fake.answer(provider.reply({ text: 'ok', stop: 'end' }))
    expect(await next()).toMatchObject({ tokensIn: 120, tokensOut: 42 })
  })

  test.each(['length', 'refusal'] as const)('reports %s and returns no tool calls', async (stop) => {
    fake.answer(provider.reply({ calls: [a], stop }))
    expect(await next()).toMatchObject({ stop, toolCalls: [] })
  })

  test('hands over arguments that are not an object as a string', async () => {
    fake.answer(provider.reply({ calls: [{ name: 'read_file', input: provider.badInput }], stop: 'tool' }))
    const { toolCalls } = await next()
    const raw = typeof provider.badInput === 'string' ? provider.badInput : JSON.stringify(provider.badInput)
    expect(toolCalls[0]!.input).toBe(raw)
  })

  test('rethrows an abort as it is', async () => {
    fake.answer({ hang: true })
    const stop = new AbortController()
    const call = next([ask], stop.signal)
    setTimeout(() => stop.abort(), 50)
    const error = await call.then(() => null, (e: Error) => e)
    expect(`${error?.constructor.name} ${error?.name}`).toMatch(/Abort/)
    expect(error).not.toBeInstanceOf(ModelError)
  })

  const failures: [string, Answer, RegExp][] = [
    ['a wrong key', provider.unknownKey, /did not accept the API key\. Check \w+_API_KEY/],
    ['no access', provider.error(403, `denied ${KEY}`), /no access to (gemini|gpt|claude)-test/],
    ['an unknown model', provider.error(404, `no model ${KEY}`), /does not know the model/],
    ['a rate limit', provider.error(429, `slow down ${KEY}`, 'rate_limit_error'), /limiting how fast/],
    ['no credit', provider.noCredit, /out of credit/],
    ['a provider that is down', provider.error(503, `overloaded ${KEY}`), /is having problems/],
    ['a rejected request', provider.error(400, `bad field ${KEY}`), /rejected the request \(error 400\)/],
  ]
  test.each(failures)('explains %s without the key', async (_, answer, message) => {
    fake.answer(answer)
    const error = await next().then(() => null, (e: Error) => e)
    expect(error).toBeInstanceOf(ModelError)
    expect(error!.message).toMatch(message)
    expect(error!.message).toContain(provider.calledAt?.(fake.url) ?? provider.name)
    expect(`${error!.stack} ${JSON.stringify(error)}`).not.toContain(KEY)
    expect(error!.cause).toBeUndefined()
  })

  test('tries a rate limit again before giving up', async () => {
    fake.answer(provider.error(429, 'slow down'), provider.reply({ text: 'ok', stop: 'end' }))
    expect(await next()).toMatchObject({ text: 'ok' })
    expect(fake.requests).toHaveLength(2)
  })

  test.each([
    ['soon', '18.5', 18_500, /limiting how fast/],
    ['much later', '45723', null, /has used up its calls to \S+-test for now\. Start the run again in 13 hours, or choose another model\./],
  ])('knows how long to wait when the provider says to come back %s', async (_, seconds, waitMs, message) => {
    const answer = provider.error(429, `Too many calls. Please retry in ${seconds}s.`)
    // Google has no header for it, and the others don't say it in the text.
    fake.answer({ ...answer, headers: { ...answer.headers, 'retry-after': seconds } })
    const error = await next().then(() => null, (e: ModelError) => e)
    expect(error).toMatchObject({ waitMs, message: expect.stringMatching(message) })
  })

  test('explains a server that cannot be reached', async () => {
    const gone = await fakeServer()
    await gone.close()
    const request = { system: '', messages: [ask], tools, signal: new AbortController().signal }
    await expect(provider.make(gone.url).next(request)).rejects.toThrow(/Could not reach/)
  })
})

describe('differences between providers', () => {
  const request = { system: 's', messages: [ask], tools, signal: new AbortController().signal }

  test.each([
    ['a blocked prompt', { promptFeedback: { blockReason: 'SAFETY' } }],
    ['no candidates', { candidates: [] }],
  ])('Gemini: %s is a refusal', async (_, body) => {
    fake.answer({ body })
    expect(await gemini.make(fake.url).next(request)).toMatchObject({ stop: 'refusal', toolCalls: [] })
  })

  test('Gemini: makes an id when there is none, and does not send it back', async () => {
    const model = gemini.make(fake.url)
    fake.answer({ body: { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'read_file' } }] }, finishReason: 'STOP' }] } })
    const first = await model.next(request)
    const [call] = first.toolCalls
    expect(call).toMatchObject({ input: {} })
    expect(call!.id).toBeTruthy()
    await model.next({
      ...request,
      messages: [ask, { role: 'assistant', ...first }, { role: 'tool', outputs: [{ callId: call!.id, name: 'read_file', output: 'x', isError: false }] }],
    })
    expect(fake.requests[1]!.body.contents[2].parts).toEqual([{ functionResponse: { name: 'read_file', response: { output: 'x' } } }])
  })

  test('OpenAI: a refusal field is a refusal', async () => {
    fake.answer({ body: { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: null, refusal: 'No.' } }] } })
    expect(await openai.make(fake.url).next(request)).toMatchObject({ stop: 'refusal', text: 'No.' })
  })

  test('OpenAI format: copes with a server that sends no call ids, says "stop" and reports thinking apart', async () => {
    fake.answer({
      body: {
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '', tool_calls: [{ type: 'function', function: { name: 'read_file', arguments: '' } }] } }],
        usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 20 },
      },
    })
    const reply = await openai.make(fake.url).next(request)
    const [call] = reply.toolCalls
    expect(reply).toMatchObject({ stop: 'tool', tokensOut: 10 })
    expect(call).toMatchObject({ input: {} })
    expect((reply.raw as any).tool_calls[0].id).toBe(call!.id)
    expect(call!.id).toBeTruthy()
  })

  test('OpenAI format: says so when the address does not answer in this format', async () => {
    fake.answer({ body: { hello: 'world' } })
    await expect(openai.make(fake.url).next(request)).rejects.toThrow(/not in the OpenAI format/)
  })

  const needsNone = openai.error(400, "Function tools with reasoning_effort are not supported for gpt-test. Set reasoning_effort to 'none'.")

  test('OpenAI format: reads the errors of Google’s server, which come in a list', async () => {
    fake.answer({ status: 429, headers: { 'retry-after-ms': '1' }, body: [{ error: { code: 429, message: 'You exceeded your current quota. Please retry in 12h42m3.27s.', status: 'RESOURCE_EXHAUSTED' } }] })
    await expect(openai.make(fake.url).next({ system: '', messages: [ask], tools, signal: new AbortController().signal })).rejects.toThrow(/used up its calls to gpt-test for now\. Start the run again in 13 hours/)
  })

  test('OpenAI: turns reasoning off for a model that cannot use tools with it', async () => {
    const model = openai.make(fake.url)
    fake.answer(needsNone, openai.reply({ text: 'ok', stop: 'end' }))
    await model.next(request)
    await model.next(request)
    expect(fake.requests.map((r) => r.body.reasoning_effort)).toEqual([undefined, 'none', 'none'])
  })

  test('OpenAI: says to pick another model when that does not help', async () => {
    fake.answer(needsNone)
    await expect(openai.make(fake.url).next(request)).rejects.toThrow(/cannot use tools through Chat Completions\. Choose another model/)
  })

  test('Anthropic: a stream with arguments that are not JSON is explained, not a crash', async () => {
    const answer = anthropic.reply({ calls: [{ name: 'read_file', input: {} }], stop: 'tool' })
    for (const event of answer.sse as any[]) if (event.delta?.partial_json) event.delta.partial_json = 'not json {'
    fake.answer(answer)
    const error = await anthropic.make(fake.url).next(request).then(() => null, (e: Error) => e)
    expect(error).toBeInstanceOf(ModelError)
    expect(error!.message).toMatch(/could not be read/)
  })

  test('Anthropic: an error in the middle of a stream is explained', async () => {
    const start = (anthropic.reply({ stop: 'end' }).sse as any[])[0]
    fake.answer({ sse: [start, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }] })
    await expect(anthropic.make(fake.url).next(request)).rejects.toThrow(/is having problems/)
  })
})
