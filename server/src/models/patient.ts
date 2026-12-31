import { setTimeout as sleep } from 'node:timers/promises'
import { ModelError, type ModelClient } from './client.ts'

/** The longest that one call waits for its turn, in milliseconds. */
export const longestWait = 120_000

/**
 * Waits and tries again when the provider asks for it. A free key allows only a few calls a minute, and a sweep
 * makes more than that. All runs share the wait, so none of them uses up the next minute with calls that fail.
 */
export function patient(client: ModelClient): ModelClient {
  let openAt = 0
  return {
    ...client,
    async next(request) {
      const giveUpAt = Date.now() + longestWait
      while (true) {
        if (openAt > Date.now()) await sleep(openAt - Date.now(), undefined, { signal: request.signal })
        try {
          return await client.next(request)
        } catch (error) {
          if (!(error instanceof ModelError) || error.waitMs === null) throw error
          const again = Date.now() + error.waitMs
          if (again > giveUpAt) throw error
          openAt = Math.max(openAt, again)
        }
      }
    },
  }
}
