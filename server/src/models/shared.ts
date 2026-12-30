// What the three adapters have in common: reading tool arguments and explaining failures.
import { ModelError, type Price } from './client.ts'

export type AdapterOptions = { model: string; apiKey: string; price: Price; baseUrl?: string }

/** Anything but a JSON object is passed on as the raw string, so the loop can answer with an error. */
export function toolInput(value: unknown): unknown {
  let parsed = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value || '{}')
    } catch {
      return value
    }
  }
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed
  return typeof value === 'string' ? value : JSON.stringify(value)
}

type Failure = {
  provider: string
  model: string
  keyName: string
  /** The HTTP status, when the provider answered with an error. */
  status?: number
  /** The provider's own words. Only used to tell errors apart: they may repeat the key. */
  detail: string
  unreachable: boolean
}

export function modelError({ provider, model, keyName, status, detail, unreachable }: Failure): ModelError {
  const say = (message: string) => new ModelError(message)
  if (unreachable) return say(`Could not reach ${provider}. Check your connection, then start the run again.`)
  if (status === 402 || /insufficient_quota|billing_error|credit balance|credits (are )?(depleted|exhausted)/i.test(detail))
    return say(`Your ${provider} account is out of credit. Add credit, then start the run again.`)
  if (status === 401 || /API_KEY_INVALID|API key not valid|API key expired/i.test(detail))
    return say(`${provider} did not accept the API key. Check ${keyName} in .env, then restart the server.`)
  if (status === 403) return say(`Your ${provider} API key has no access to ${model}. Check the key's permissions or choose another model.`)
  if (status === 404) return say(`${provider} does not know the model ${model}. Check the model name and the server address.`)
  if (status === 429) return say(`${provider} is limiting how fast you can call it. Wait a few minutes, then start the run again.`)
  if (status !== undefined && status >= 500) return say(`${provider} is having problems. Wait a few minutes, then start the run again.`)
  if (status !== undefined) return say(`${provider} rejected the request (error ${status}). Check that ${model} can call tools.`)
  return say(`The answer from ${provider} could not be read. Start the run again.`)
}
