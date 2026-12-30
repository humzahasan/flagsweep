import { describe, expect, test } from 'vitest'
import { loadConfig, type Config } from '../src/config.ts'
import { createModel } from '../src/models/index.ts'

const base = loadConfig(new URL('../../flagsweep.config.json', import.meta.url).pathname, {})
const price = { input: 1, output: 2 }
const withModel = (model: string | null, prices: Config['prices'] = model ? { [model]: price } : {}): Config => ({ ...base, model, prices })

describe('createModel', () => {
  test.each([
    ['gemini:some-model', { GEMINI_API_KEY: 'k' }],
    ['openai:some-model', { OPENAI_API_KEY: 'k' }],
    ['anthropic:some-model', { ANTHROPIC_API_KEY: 'k' }],
    ['openai:llama3.2:8b', { OPENAI_BASE_URL: 'http://localhost:11434/v1' }],
  ])('builds %s', (id, env) => {
    const { model, problem } = createModel(withModel(id), env)
    expect(problem).toBeNull()
    expect(model).toMatchObject({ id, price })
  })

  test.each([
    ['no model is set', withModel(null), {}, /No model is set.*FLAGSWEEP_MODEL/],
    ['the provider is unknown', withModel('mistral:x'), {}, /"mistral:x".*gemini:.*openai:.*anthropic:/],
    ['there is no model name', withModel('gemini'), {}, /provider:model/],
    ['the Gemini key is missing', withModel('gemini:m'), {}, /Add GEMINI_API_KEY to \.env/],
    ['the OpenAI key is missing', withModel('openai:m'), { GEMINI_API_KEY: 'k' }, /Add OPENAI_API_KEY to \.env/],
    ['the Anthropic key is missing', withModel('anthropic:m'), {}, /Add ANTHROPIC_API_KEY to \.env/],
    ['the address is not one', withModel('openai:m'), { OPENAI_BASE_URL: 'localhost' }, /OPENAI_BASE_URL.*http/],
    [
      'there is no price',
      withModel('gemini:m', { 'gemini:other': price }),
      { GEMINI_API_KEY: 'k' },
      /flagsweep\.config\.json.*"prices": \{ "gemini:m": \{ "input": .*"output": .*https:\/\/ai\.google\.dev/,
    ],
    ['the price is half written', withModel('openai:m', { 'openai:m': { input: 1 } as never }), { OPENAI_API_KEY: 'k' }, /no price for openai:m/],
  ])('says what to do when %s', (_, config, env, expected) => {
    const { model, problem } = createModel(config, env)
    expect(model).toBeNull()
    expect(problem).toMatch(expected)
  })
})
