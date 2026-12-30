import type { Config } from '../config.ts'
import { anthropicModel } from './anthropic.ts'
import type { ModelClient } from './client.ts'
import { geminiModel } from './gemini.ts'
import { openaiModel } from './openai.ts'
import { patient } from './patient.ts'

const providers = {
  gemini: { make: geminiModel, keyName: 'GEMINI_API_KEY', prices: 'https://ai.google.dev/gemini-api/docs/pricing' },
  openai: { make: openaiModel, keyName: 'OPENAI_API_KEY', prices: 'https://developers.openai.com/api/docs/pricing' },
  anthropic: { make: anthropicModel, keyName: 'ANTHROPIC_API_KEY', prices: 'https://platform.claude.com/docs/en/about-claude/pricing' },
}

/** Never throws for a setup mistake: the console shows the problem and the server still starts. */
export function createModel(config: Config, env: NodeJS.ProcessEnv): { model: ModelClient | null; problem: string | null } {
  const no = (problem: string) => ({ model: null, problem })
  const id = config.model
  if (!id)
    return no('No model is set. Add FLAGSWEEP_MODEL=gemini:<model name> to .env, or set "model" in flagsweep.config.json. Then restart the server.')

  const [, name, model] = /^([^:]+):(.+)$/.exec(id) ?? []
  const provider = name && Object.hasOwn(providers, name) ? providers[name as keyof typeof providers] : null
  if (!provider || !model)
    return no(`"${id}" is not a model FlagSweep knows. Write it as provider:model, starting with gemini:, openai: or anthropic:. Then restart the server.`)

  const baseUrl = name === 'openai' ? env.OPENAI_BASE_URL || undefined : undefined
  if (baseUrl && !/^https?:\/\/./.test(baseUrl))
    return no('OPENAI_BASE_URL is not a web address. Start it with http:// or https://, then restart the server.')

  // A server of your own may not ask for a key, but the SDK wants one.
  const apiKey = env[provider.keyName] || (baseUrl ? 'none' : '')
  if (!apiKey) return no(`There is no API key for ${id}. Add ${provider.keyName} to .env, then restart the server.`)

  const price = config.prices[id]
  if (typeof price?.input !== 'number' || typeof price.output !== 'number') {
    const where = baseUrl ? "your server's price list (use 0 if it is free)" : provider.prices
    return no(
      `There is no price for ${id}, so the cost limit can't work. Add it to flagsweep.config.json, in dollars for one million tokens: "prices": { "${id}": { "input": INPUT_PRICE, "output": OUTPUT_PRICE } }. Look up the two numbers at ${where}. Then restart the server.`,
    )
  }
  return { model: patient(provider.make({ model, apiKey, price, baseUrl })), problem: null }
}
