import { conflict } from '../flags/index.ts'
import type { Decision, Flag } from '../types.ts'

/** The decision table as a rule the server enforces. The model decides; this stops a wrong decision. */
export type Refusal = {
  /** Stays the same when the wording changes, because the evals count these. */
  rule: 'kill-switch' | 'other-file' | 'not-in-file' | 'dynamic-name' | 'rollout' | 'no-date' | 'too-new' | 'wrong-branch' | 'still-used' | 'not-checked' | 'outside'
  message: string
}

/** Rules about the flag itself. Breaking one means the agent misjudged the flag, not that it made a slip. */
export const judgementRules: Refusal['rule'][] = ['kill-switch', 'other-file', 'not-in-file', 'dynamic-name', 'rollout', 'no-date', 'too-new', 'wrong-branch']

/** Why this flag's code must not be changed at all, or null when it may be. */
export function mayRemove(flag: Flag, staleDays: number): Refusal | null {
  const different = conflict(flag)
  if (different) {
    return { rule: 'other-file', message: `"${flag.name}" is ${different}, so its code is still in use there. Finish with leave.` }
  }
  if (!flag.inFile) {
    return { rule: 'not-in-file', message: `"${flag.name}" isn't in the flag file, so nobody knows if it should be on or off. Finish with hand_over.` }
  }
  if (flag.permanent) {
    return { rule: 'kill-switch', message: `"${flag.name}" is a kill switch, so it must stay. Finish with leave.` }
  }
  if (flag.usage.kind === 'dynamic') {
    return { rule: 'dynamic-name', message: `The code may build or look up "${flag.name}" while it runs, so not every use of it can be found. Finish with hand_over.` }
  }
  if (flag.rollout !== 0 && flag.rollout !== 100) {
    return { rule: 'rollout', message: `"${flag.name}" is on for ${flag.rollout}% of users, so both branches are in use. Finish with leave.` }
  }
  if (flag.age.days === null) {
    return { rule: 'no-date', message: `Nobody knows how long "${flag.name}" has been like this. Finish with hand_over.` }
  }
  if (flag.age.days < staleDays) {
    return { rule: 'too-new', message: `"${flag.name}" changed ${flag.age.days} ${flag.age.days === 1 ? 'day' : 'days'} ago, and it must stay the same for ${staleDays} days first. Finish with leave.` }
  }
  return null
}

export function rightBranch(flag: Flag, decision: Decision): Refusal | null {
  const right = flag.rollout === 100 ? 'keep_on' : 'keep_off'
  if (decision === right) return null
  return {
    rule: 'wrong-branch',
    message: `"${flag.name}" is ${flag.rollout === 100 ? 'on' : 'off'} for everyone, so users see the "${flag.rollout === 100 ? 'on' : 'off'}" code today. Keep that code and finish with ${right}.`,
  }
}
