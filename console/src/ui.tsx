import type { ReactNode } from 'react'
import type { Age, Decision, RunState } from './api.ts'

const states: Record<RunState, { label: string; tone: string }> = {
  queued: { label: 'Queued', tone: 'idle' },
  running: { label: 'Running', tone: 'active' },
  review: { label: 'Needs review', tone: 'ask' },
  handed: { label: 'Handed over', tone: 'ask' },
  approved: { label: 'Approved', tone: 'good' },
  left: { label: 'Left in place', tone: 'idle' },
  rejected: { label: 'Rejected', tone: 'bad' },
}

export const stateLabel = (state: RunState) => states[state].label

export function StateBadge({ state }: { state: RunState }) {
  return <span className={`state ${states[state].tone}`}>{states[state].label}</span>
}

export const decisionLabel: Record<Decision, string> = {
  keep_on: 'Remove the flag, keep the “on” code',
  keep_off: 'Remove the flag, keep the “off” code',
  leave: 'Leave the flag',
  hand_over: 'Hand over to a person',
  remove_unused: 'Remove unused entries',
}

export function AgeText({ age }: { age: Age | null }) {
  if (!age || age.days === null) return <span className="quiet">No date</span>
  return (
    <span>
      {age.source === 'at-least' && 'At least '}{age.days} {age.days === 1 ? 'day' : 'days'}
      {' '}
      {age.source === 'estimated'
        ? <span className="tag ask" title="The file only has the date this flag was added, so it may have changed since">estimated</span>
        : <span className="quiet small">{age.source === 'file' ? 'from the file' : 'from git'}</span>}
    </span>
  )
}

export const rolloutText = (rollout: number | null) =>
  rollout === null ? 'Not in the flag file' : rollout === 100 ? 'On for everyone' : rollout === 0 ? 'Off for everyone' : `On for ${rollout}%`

export const money = (dollars: number) => (dollars > 0 && dollars < 0.01 ? 'under $0.01' : `$${dollars.toFixed(2)}`)

export function Notice({ tone = 'idle', title, children }: { tone?: 'idle' | 'ask' | 'bad'; title: string; children?: ReactNode }) {
  return (
    <div className={`notice ${tone}`} role={tone === 'bad' ? 'alert' : undefined}>
      <strong>{title}</strong>
      {children && <div>{children}</div>}
    </div>
  )
}
