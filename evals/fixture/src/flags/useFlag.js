import config from '../../flags.json'
import { viewer } from '../session/viewer.js'

const rollouts = new Map(config.flags.map((flag) => [flag.key, flag.rollout]))

/**
 * A number from 0 to 99 that stays the same for one viewer and one name,
 * so a partial rollout doesn't flicker between visits.
 */
function bucketFor(name, viewerId) {
  let hash = 2166136261
  for (const char of `${name}:${viewerId}`) {
    hash ^= char.charCodeAt(0)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) % 100
}

/** A name that isn't in the flag file reads as off. */
export function useFlag(name) {
  return bucketFor(name, viewer.id) < (rollouts.get(name) ?? 0)
}
