// What the three adapters have in common: reading tool arguments and explaining failures.
import { ModelError, type Price } from './client.ts'
import { longestWait } from './patient.ts'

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
  /** The retry-after header, in seconds. */
  retryAfter?: string | null
  unreachable: boolean
}

/** How long a provider asks us to wait, in milliseconds. Google says it in the error: "Please retry in 1h2m3.5s." */
function askedToWait(detail: string, retryAfter?: string | null): number | null {
  if (retryAfter && Number(retryAfter) >= 0) return Number(retryAfter) * 1000
  const [found, hours = 0, minutes = 0, seconds = 0] = /retry in (?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/i.exec(detail) ?? []
  const wait = (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000
  return found && wait ? wait : null
}

function inWords(ms: number): string {
  const [n, unit] = ms >= 5_400_000 ? [ms / 3_600_000, 'hour'] : [ms / 60_000, 'minute']
  const count = Math.max(1, Math.round(n))
  return `${count} ${unit}${count === 1 ? '' : 's'}`
}

export function modelError({ provider, model, keyName, status, detail, retryAfter, unreachable }: Failure): ModelError {
  const say = (message: string, waitMs?: number) => new ModelError(message, waitMs)
  if (unreachable) return say(`Could not reach ${provider}. Check your connection, then start the run again.`)
  if (status === 402 || /insufficient_quota|billing_error|credit balance|credits (are )?(depleted|exhausted)/i.test(detail))
    return say(`Your ${provider} account is out of credit. Add credit, then start the run again.`)
  if (status === 401 || /API_KEY_INVALID|API key not valid|API key expired/i.test(detail))
    return say(`${provider} did not accept the API key. Check ${keyName} in .env, then restart the server.`)
  if (status === 403) return say(`Your ${provider} API key has no access to ${model}. Check the key's permissions or choose another model.`)
  if (status === 404) return say(`${provider} does not know the model ${model}. Check the model name and the server address.`)
  if (status === 429) {
    const wait = askedToWait(detail, retryAfter) ?? 20_000
    if (wait > longestWait) return say(`Your ${provider} API key has used up its calls to ${model} for now. Start the run again in ${inWords(wait)}, or choose another model.`)
    return say(`${provider} is limiting how fast you can call it. Wait a few minutes, then start the run again.`, wait)
  }
  // 503 and 529 mean that it is too busy, which often passes.
  if (status !== undefined && status >= 500)
    return say(`${provider} is having problems. Wait a few minutes, then start the run again.`, status === 503 || status === 529 ? 15_000 : undefined)
  if (status !== undefined) return say(`${provider} rejected the request (error ${status}). Check that ${model} can call tools.`)
  return say(`The answer from ${provider} could not be read. Start the run again.`)
}
