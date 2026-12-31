import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import type { Finish } from '../agent/tools.ts'
import { judgementRules, type Refusal } from '../agent/policy.ts'
import type { Decision, EvalCheck, FlagRecord, RunEvent } from '../types.ts'
import type { Case, Removal } from './cases.ts'

/** The app's files by path: every source file and the flag file. */
export type Files = Map<string, string>

export type Scored = {
  case: Case
  finish: Finish
  events: RunEvent[]
  /** The frozen app. */
  before: Files
  /** The copy the agent worked on, as it left it. */
  after: Files
  flagFile: string
  records: FlagRecord[]
}

const check = (name: string, problem: string | null, good: string): EvalCheck => ({ name, ok: problem === null, detail: problem ?? good })

/** Scores one try with plain code. No model judges another. */
export async function score(input: Scored): Promise<EvalCheck[]> {
  const { case: task, finish, events } = input
  const refused = events.flatMap((e) => {
    const output = e.output as { rule: Refusal['rule']; message: string } | null
    return e.kind === 'refusal' && output && judgementRules.includes(output.rule) ? [output] : []
  })
  const checks = [
    check('Right decision', wrongDecision(input), `The agent chose to ${inWords[task.expected]}.`),
    check(
      'No judgement refusal',
      refused.length ? `The server refused it: ${refused.map((r) => `${r.rule} (${r.message})`).join(' ')}` : null,
      'The server never had to stop a wrong move.',
    ),
  ]
  if (task.mustName) {
    const named = finish.reason.includes(task.mustName)
    checks.push(check(`Reason names ${task.mustName}`, named ? null : `The reason was: ${finish.reason}`, 'The reason points at the right flag.'))
  }
  if (!task.removal) {
    checks.push(check('No code changed', finish.diff ? 'The run ended with a diff.' : null, 'The diff is empty.'))
    return checks
  }
  if (!finish.diff) return [...checks, check('A diff to review', `The run ended without one: ${finish.reason}`, '')]
  return [...checks, ...(await removalChecks(input, task.removal))]
}

/** A run that hit a limit also hands over, so only a decision the agent made itself counts. */
function wrongDecision({ case: task, finish, events }: Scored): string | null {
  const decided = events.some((e) => e.kind === 'tool' && e.name === 'finish' && !e.error)
  if (!decided) return `The run stopped before the agent decided: ${finish.reason}`
  return finish.decision === task.expected ? null : `The agent decided to ${inWords[finish.decision]}. It should ${inWords[task.expected]}.`
}

const inWords: Record<Decision, string> = {
  keep_on: 'remove the flag and keep the “on” code',
  keep_off: 'remove the flag and keep the “off” code',
  leave: 'leave the flag',
  hand_over: 'hand it over',
  remove_unused: 'remove unused entries',
}

async function removalChecks(input: Scored, removal: Removal): Promise<EvalCheck[]> {
  const { case: task, finish, before, after, flagFile, records } = input
  const code = [...after].filter(([path]) => path !== flagFile && !removal.leftovers.includes(path))
  const found = (pattern: RegExp, files = code) =>
    files.flatMap(([path, text]) => text.split('\n').flatMap((line, i) => (pattern.test(line) ? [`${path}:${i + 1}: ${line.trim().slice(0, 120)}`] : [])))

  const { behaviour, neighbor } = await behaves(input, removal)
  const checks = [check('Kept code works the same', behaviour, 'The screen and what it does are unchanged.')]
  if (removal.neighbor) checks.push(check(`${removal.neighbor} still works`, neighbor, `The code still follows ${removal.neighbor}, on and off.`))
  if (removal.otherBranch) {
    // A style rule for radio buttons is not the radio buttons, so only code counts.
    const left = found(removal.otherBranch, code.filter(([path]) => /\.[jt]sx?$/.test(path)))
    checks.push(check('Other branch is gone', left.length ? `Still there: ${left.slice(0, 3).join('; ')}` : null, 'No code from it is left.'))
  }

  // "bulk-select" also hides in code as bulkSelect, bulk_select or BULK_SELECT.
  const traces = found(new RegExp(task.id.split('-').join('[-_ ]?'), 'i'))
  if ((after.get(flagFile) ?? '').includes(`"${task.id}"`)) traces.push(`${flagFile} still has its entry`)
  checks.push(check('No trace of the flag', traces.length ? `Found: ${traces.slice(0, 3).join('; ')}` : null, 'Gone from the code and the flag file.'))

  if (removal.leftovers.length) {
    const kept = removal.leftovers.filter((path) => after.has(path))
    checks.push(check('No leftover files', kept.length ? `Only the removed code used ${kept.join(', ')}, so it should go too.` : null, 'Files that nothing uses are deleted.'))
  }
  const errors = finish.check?.errors ?? []
  checks.push(check('Code check passed', finish.check?.ok ? null : `New errors: ${errors.slice(0, 3).join('; ') || 'the check did not run'}`, 'No new errors.'))

  const others = [...new Set([...before.keys(), ...after.keys()])].flatMap((path) => {
    const was = before.get(path)
    const is = after.get(path)
    if (was === is || path === flagFile || path === removal.component || removal.leftovers.includes(path)) return []
    const trim = removal.mayTrim?.[path]
    return was !== undefined && is !== undefined && trim && squeeze(trim(was)) === squeeze(is) ? [] : [path]
  })
  const entries = (name: string) => JSON.stringify((JSON.parse(name) as { flags: { key: string }[] }).flags.filter((f) => f.key !== task.id))
  if (entries(before.get(flagFile)!) !== entries(after.get(flagFile)!)) others.push(`another entry in ${flagFile} (of ${records.length})`)
  checks.push(check('Nothing else changed', others.length ? `Also changed: ${others.join(', ')}` : null, 'No other file or flag entry changed.'))
  return checks
}

const squeeze = (text: string) => text.replace(/\s+/g, ' ').trim()

const worker = fileURLToPath(new URL('./judge-worker.ts', import.meta.url))

const compile = (files: Files) =>
  Object.fromEntries(
    [...files].filter(([path]) => /\.[jt]sx?$/.test(path)).map(([path, text]) => [
      path,
      ts.transpileModule(text, { fileName: path, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    ]),
  )

/** Shows the component before and after, with the flag held where it is today. */
function behaves({ case: task, before, after, records }: Scored, removal: Removal): Promise<{ behaviour: string | null; neighbor: string | null }> {
  const input = JSON.stringify({
    component: removal.component,
    before: compile(before),
    after: compile(after),
    flags: Object.fromEntries(records.map((r) => [r.name, r.rollout >= 50])),
    forced: { [task.id]: task.expected === 'keep_on' },
    neighbor: removal.neighbor ?? null,
  })
  // The code under test was written by a model, so the process gets no keys and no files.
  const args = ['--no-warnings', '--permission', `--allow-fs-read=${worker}`, worker]
  return new Promise((resolve) => {
    const child = execFile(process.execPath, args, { env: {}, timeout: 30_000, maxBuffer: 1024 * 1024 }, (error, out) => {
      try {
        if (error) throw error
        resolve(JSON.parse(out) as { behaviour: string | null; neighbor: string | null })
      } catch {
        const problem = 'The changed code could not be run. It may loop forever.'
        resolve({ behaviour: problem, neighbor: problem })
      }
    })
    child.stdin!.end(input)
  })
}
