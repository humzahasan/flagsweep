// The shared contract. The console imports these types too, so keep this file free of runtime code.

/** One entry in the flag file, whatever its format. */
export type FlagRecord = {
  name: string
  /** 0 to 100. A plain on/off flag becomes 100 or 0. */
  rollout: number
  addedAt?: string
  changedAt?: string
  /** True for a kill switch. */
  permanent: boolean
}

/**
 * Where an age came from. "at-least" means the rollout is the same in every version that git has, so the flag may be older.
 * "estimated" means the file only had the date the flag was added.
 */
export type AgeSource = 'file' | 'git' | 'at-least' | 'estimated' | 'none'
export type Age = { days: number | null; source: AgeSource }

/**
 * call:    a flag function is asked for exactly this name
 * pattern: the name is one of several that this place can ask for, or is written where a runtime lookup could find it
 * string:  the name is written out as a string, so code we can't follow may ask for it
 * text:    the name is only words here, such as a comment or a CSS class
 */
export type Site = { file: string; line: number; text: string; how: 'call' | 'pattern' | 'string' | 'text' }

export type Usage = {
  /** The strongest kind among the sites, from dynamic (any pattern) through direct (any call or string) to text and none. */
  kind: 'direct' | 'dynamic' | 'text' | 'none'
  sites: Site[]
  /** Why a name that the code never mentions may still be used. */
  doubt: string | null
}

/** What the sorting decided, before any model call. */
export type Group = 'run' | 'stay' | 'unused' | 'person'

export type Flag = {
  name: string
  /** null when the flag is not in the flag file. */
  rollout: number | null
  inFile: boolean
  /** What the other flag files that list it say. */
  others: { file: string; rollout: number }[]
  permanent: boolean
  age: Age
  usage: Usage
  group: Group
  reason: string
}

export type Language = 'typescript' | 'javascript'

export type FlagList = {
  target: string
  flagFile: string
  otherFlagFiles: string[]
  /** Files that seem to list the same flags, but that the config doesn't mention. */
  unlistedFlagFiles: string[]
  language: Language
  staleDays: number
  flags: Flag[]
  /** Unused entries that are old enough for the cleanup diff. */
  removableUnused: string[]
}

/** The list, plus the flags that a sweep would start a run for now. */
export type FlagsView = FlagList & { sweepable: string[] }

export type Decision = 'keep_on' | 'keep_off' | 'leave' | 'hand_over' | 'remove_unused'

export type RunState =
  | 'queued'
  | 'running'
  | 'review'
  | 'approved'
  | 'left'
  | 'handed'
  | 'rejected'

export type RunKind = 'agent' | 'unused' | 'eval'

export type CheckResult = { ok: boolean; language: Language; errors: string[] }

export type Run = {
  id: string
  kind: RunKind
  sweepId: string | null
  /** The flag name, or "N unused entries" for the cleanup diff. */
  flag: string
  /** The rollout when the run started. null when the flag isn't in the flag file. */
  rollout: number | null
  state: RunState
  decision: Decision | null
  /** From the agent, or from the server when it stopped the run. */
  reason: string | null
  /** True when the server ended the run, so the hand-over is not the agent's own decision. */
  stopped: boolean
  /** Why a person rejected the diff. */
  rejectReason: string | null
  age: Age | null
  model: string | null
  agentVersion: string | null
  baseCommit: string | null
  steps: number
  cost: number
  /** Lists and live messages leave this out to stay small. Load the run to get it. */
  diff: string | null
  check: CheckResult | null
  branch: string | null
  prUrl: string | null
  createdAt: string
}

export type EventKind = 'state' | 'model' | 'tool' | 'refusal'

export type RunEvent = {
  id: number
  runId: string
  at: string
  step: number | null
  kind: EventKind
  /** The tool name, the model id, or the new state. */
  name: string
  input: unknown
  output: unknown
  error: string | null
  tokensIn: number | null
  tokensOut: number | null
  latencyMs: number | null
}

export type SweepState = 'running' | 'paused' | 'done'

export type Sweep = {
  id: string
  state: SweepState
  /** Why it is paused, in words for the person using the console. */
  note: string | null
  costLimit: number
  cost: number
  counts: Record<RunState, number>
  createdAt: string
}

/** nextLimit is the cost limit it would have after continuing. It only grows when there is no room for another run. */
export type SweepStatus = Sweep & { nextLimit: number }

export type Settings = {
  model: string | null
  /** Why runs can't start, in words for the person using the console. null when they can. */
  modelProblem: string | null
  limits: Limits
  /** False means approving creates a local branch and no pull request. */
  canOpenPullRequests: boolean
}

/** steps, minutes and runCost are for one run. checkSeconds is for one edit or one code check, 90 by default. */
export type Limits = { steps: number; minutes: number; runCost: number; sweepCost: number; atOnce: number; checkSeconds?: number }

export type RunDetail = { run: Run; events: RunEvent[] }

/** What the server pushes over SSE: the new event, and the run as it is after that event. */
export type LiveMessage = { event: RunEvent; run: Run }

// ── Evals ────────────────────────────────────────────────────────────────

export type EvalCheck = { name: string; ok: boolean; detail: string }

export type EvalTry = {
  caseId: string
  tryNumber: number
  runId: string
  passed: boolean
  checks: EvalCheck[]
  cost: number
}

export type EvalCaseInfo = {
  id: string
  title: string
  situation: string
  level: 'easy' | 'hard'
  expected: Decision
}

export type EvalVersion = {
  agentVersion: string
  model: string
  createdAt: string
  tries: EvalTry[]
  cost: number
  /** True once every case has all three of its tries. */
  complete: boolean
}

export type EvalReport = {
  cases: EvalCaseInfo[]
  /** Newest first. */
  versions: EvalVersion[]
  running: boolean
  /** What starting the evals would do now. null without a model. */
  next: { agentVersion: string; model: string; runs: number; spent: number; costLimit: number } | null
  /** Why tries are still missing: the cost limit, the model provider or the server. */
  stopped: { by: 'cost' | 'provider' | 'server'; reason: string } | null
}
