import { Ajv, type ValidateFunction } from 'ajv'
import { inSource, type Config } from '../config.ts'
import { conflict, distance, flagFiles, inWords, readerFor, scanCode } from '../flags/index.ts'
import type { ToolSpec } from '../models/client.ts'
import type { CheckResult, Decision, Flag, FlagList, Site } from '../types.ts'
import { checkCode, newErrors, type CodeError } from './check.ts'
import { mayRemove, rightBranch, type Refusal } from './policy.ts'
import type { Workspace } from './workspace.ts'

const object = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
const text = (description: string) => ({ type: 'string', description })

export const toolSpecs: ToolSpec[] = [
  {
    name: 'list_flags',
    description: 'Shows flags from the flag file: the rollout in percent, whether it is marked permanent, and how many days ago it last changed. Give a name to see one flag, with similar names. Leave the name out to see every flag.',
    parameters: object({ name: text('The exact flag name') }, []),
  },
  {
    name: 'search_code',
    description: 'Finds every line in the app that contains this exact text, with its file and line number. Upper and lower case matter.',
    parameters: object({ text: { ...text('The text to look for'), minLength: 2 } }, ['text']),
  },
  {
    name: 'read_file',
    description: 'Shows a whole file, exactly as it is now, including your edits.',
    parameters: object({ path: text('A path from search_code, such as src/App.jsx') }, ['path']),
  },
  {
    name: 'propose_change',
    description: 'Edits a temporary copy of the app and shows the difference so far. Each edit replaces one piece of text that must appear exactly once in the file, so include enough lines around it. If any edit fails, none are made.',
    parameters: object(
      {
        edits: {
          type: 'array',
          items: object(
            {
              path: text('The file to edit'),
              find: { ...text('The exact text to replace, with its spaces and line breaks'), minLength: 1 },
              replace: text('The new text. Leave it empty to delete the found text.'),
            },
            ['path', 'find', 'replace'],
          ),
        },
        delete: { type: 'array', items: { type: 'string' }, description: 'Files to delete because nothing uses them any more' },
      },
      ['edits'],
    ),
  },
  {
    name: 'run_typecheck',
    description: 'Checks the edited copy with the TypeScript compiler, for JavaScript too, and shows only the errors that your edits caused.',
    parameters: object({}, []),
  },
  {
    name: 'finish',
    description: 'Ends the run with your decision. keep_on and keep_off need an edited copy that passed run_typecheck. leave and hand_over drop any edits. A decision for the wrong branch undoes them.',
    parameters: object(
      {
        decision: { type: 'string', enum: ['keep_on', 'keep_off', 'leave', 'hand_over'] },
        reason: { ...text('One to three short sentences for the reviewer'), minLength: 1 },
      },
      ['decision', 'reason'],
    ),
  },
]

const ajv = new Ajv({ allErrors: true, strict: false })
const validators = new Map<string, ValidateFunction>(toolSpecs.map((t) => [t.name, ajv.compile(t.parameters)]))

export type Finish = { decision: Decision; reason: string; diff: string | null; check: CheckResult | null; stopped?: true }

export type ToolResult =
  | { kind: 'ok'; output: string }
  /** The model can fix this: a wrong path, text that isn't there, a bad argument. */
  | { kind: 'error'; output: string }
  | { kind: 'refused'; output: string; refusal: Refusal }
  | { kind: 'finish'; output: string; finish: Finish }

const ok = (output: string): ToolResult => ({ kind: 'ok', output })
const error = (output: string): ToolResult => ({ kind: 'error', output })
const refuse = (refusal: Refusal): ToolResult => ({ kind: 'refused', output: `Not allowed. ${refusal.message}`, refusal })

const maxMatches = 60
const maxFileSize = 100_000

type Edit = { path: string; find: string; replace: string }

/** The six tools for one run. They only ever touch the temporary copy. */
export class Tools {
  private baseline: Promise<CodeError[]> | null = null
  /** The files that the agent changed or deleted. */
  private readonly changed = new Set<string>()
  private check: CheckResult | null = null
  /** Places that still read the flag after the last edit. */
  private stillUsed: Site[] = []
  /** Only the server edits these. */
  private readonly flagFiles: string[]

  constructor(
    private readonly flag: Flag,
    private readonly list: FlagList,
    private readonly workspace: Workspace,
    private readonly config: Config,
  ) {
    this.flagFiles = flagFiles({ ...config, target: workspace.target })
  }

  async call(name: string, input: unknown, signal: AbortSignal): Promise<ToolResult> {
    const validate = validators.get(name)
    if (!validate) return error(`There is no tool called ${name}. The tools are: ${toolSpecs.map((t) => t.name).join(', ')}.`)
    if (!validate(input)) {
      return error(`The input isn't right: ${ajv.errorsText(validate.errors, { dataVar: 'input' })}.`)
    }
    switch (name) {
      case 'list_flags': return this.listFlags((input as { name?: string }).name)
      case 'search_code': return this.searchCode((input as { text: string }).text)
      case 'read_file': return this.readFile((input as { path: string }).path)
      case 'propose_change': return this.proposeChange(input as { edits: Edit[]; delete?: string[] }, signal)
      case 'run_typecheck': return this.runTypecheck(signal)
      default: return this.finish(input as { decision: Decision; reason: string })
    }
  }

  private listFlags(name?: string): ToolResult {
    const inFile = this.list.flags.filter((f) => f.inFile)
    if (!name) return ok(inFile.map(describe).join('\n'))
    const flag = this.list.flags.find((f) => f.name === name && (f.inFile || f.others.length))
    const similar = inFile.filter((f) => f.name !== name && distance(f.name, name) <= 3)
    return ok([
      flag ? describe(flag) : `"${name}" isn't in the flag file.`,
      similar.length ? `Similar names in the flag file:\n${similar.map(describe).join('\n')}` : '',
    ].filter(Boolean).join('\n\n'))
  }

  private async searchCode(wanted: string): Promise<ToolResult> {
    const found: string[] = []
    // A large repo has bundles and settings that would crowd out the matches in its own code.
    const files = this.workspace.files()
    for (const path of [...files.filter((f) => inSource(this.config, f)), ...files.filter((f) => !inSource(this.config, f))]) {
      if (this.flagFiles.includes(path)) continue
      const content = await this.workspace.read(path)
      if (content.includes('\0') || !content.includes(wanted)) continue
      content.split(/\r?\n/).forEach((line, i) => {
        if (line.includes(wanted)) found.push(`${path}:${i + 1}: ${line.trim().slice(0, 200)}`)
      })
    }
    if (!found.length) return ok(`No file contains "${wanted}".`)
    const more = found.length > maxMatches ? `\n(${found.length - maxMatches} more. Search for something more exact.)` : ''
    return ok(found.slice(0, maxMatches).join('\n') + more)
  }

  private async readFile(path: string): Promise<ToolResult> {
    const file = this.workspace.find(path)
    if (!file) return error(`There is no file ${path}. Use a path from search_code.`)
    if (this.flagFiles.includes(file)) return error('Use list_flags to look at the flag file.')
    const content = await this.workspace.read(file)
    if (content.length > maxFileSize) return error(`${file} is too big to show. Use search_code to find the lines you need.`)
    return ok(content)
  }

  private async proposeChange(input: { edits: Edit[]; delete?: string[] }, signal: AbortSignal): Promise<ToolResult> {
    const refusal = mayRemove(this.flag, this.config.staleDays)
    if (refusal) return refuse(refusal)
    const removals = input.delete ?? []
    if (!input.edits.length && !removals.length) return error('There are no edits to make.')

    // Work out every new file first, so a mistake in one edit leaves the copy as it was.
    const next = new Map<string, string>()
    for (const edit of input.edits) {
      const file = this.editable(edit.path)
      if (typeof file !== 'string') return file
      const before = next.get(file) ?? (await this.workspace.read(file))
      const crlf = before.includes('\r\n')
      const [find, replace] = [edit.find, edit.replace].map((s) => (crlf ? s.replace(/\r?\n/g, '\r\n') : s)) as [string, string]
      const at = before.indexOf(find)
      if (at < 0) return error(`This text isn't in ${file}, so nothing was changed. Read the file again and copy the text exactly:\n${edit.find}`)
      if (before.indexOf(find, at + 1) >= 0) return error(`This text is in ${file} more than once, so nothing was changed. Include more lines around it:\n${edit.find}`)
      next.set(file, before.slice(0, at) + replace + before.slice(at + find.length))
    }
    const deleted = new Set<string>()
    for (const path of removals) {
      const file = this.editable(path)
      if (typeof file !== 'string') return file
      deleted.add(file)
    }

    this.baseline ??= checkCode(this.workspace.target, this.config.source)
    await this.baseline
    signal.throwIfAborted()
    for (const [file, content] of next) await this.workspace.write(file, content)
    for (const file of deleted) await this.workspace.delete(file)
    for (const file of [...next.keys(), ...deleted]) this.changed.add(file)
    this.check = null
    await this.updateFlagFiles()

    const calls = this.stillUsed
    const note = calls.length ? `\n\nThe code still reads the flag here:\n${calls.map((s) => `${s.file}:${s.line}: ${s.text}`).join('\n')}` : ''
    return ok(`Done. The difference so far:\n\n${await this.workspace.diff()}${note}\n\nNext, run run_typecheck.`)
  }

  /** The file to edit, or the answer that says why it can't be edited. */
  private editable(path: string): string | ToolResult {
    const file = this.workspace.find(path)
    if (file && this.flagFiles.includes(file)) return refuse({ rule: 'outside', message: "The server edits the flag file for you. Leave it out and send the other edits." })
    if (file && inSource(this.config, file)) return file
    if (file) return refuse({ rule: 'outside', message: `You can only change files in ${this.config.source.join(', ')}, not ${file}.` })
    return error(`There is no file ${path}, so nothing was changed.`)
  }

  /** Takes the flag's entry out of every flag file, and looks for code that still reads the flag. */
  private async updateFlagFiles(): Promise<void> {
    await removeEntries(this.workspace, this.flagFiles, [this.flag.name], this.config)
    this.stillUsed = readsOf(this.flag.name, { ...this.config, target: this.workspace.target })
  }

  private async undoEdits(): Promise<void> {
    await this.workspace.undo([...this.changed, ...this.flagFiles])
    this.changed.clear()
    this.check = null
    this.stillUsed = []
  }

  private async runTypecheck(signal: AbortSignal): Promise<ToolResult> {
    if (!this.changed.size) return error('There is nothing to check yet. Use propose_change first.')
    const errors = newErrors(await this.baseline!, await checkCode(this.workspace.target, this.config.source, signal))
    // One JavaScript file is enough for the lighter check, because its types aren't known.
    const language = [...this.changed].every((file) => /\.[mc]?tsx?$/.test(file)) ? 'typescript' : 'javascript'
    this.check = { ok: errors.length === 0, language, errors }
    return ok(errors.length ? `Your edits caused ${errors.length} new ${errors.length === 1 ? 'error' : 'errors'}:\n${errors.slice(0, 30).join('\n')}` : 'No new errors.')
  }

  private async finish({ decision, reason }: { decision: Decision; reason: string }): Promise<ToolResult> {
    if (decision === 'leave' || decision === 'hand_over') {
      return { kind: 'finish', output: 'The run is over.', finish: { decision, reason, diff: null, check: null } }
    }
    const refusal = mayRemove(this.flag, this.config.staleDays)
    if (refusal) return refuse(refusal)
    const wrong = rightBranch(this.flag, decision)
    if (wrong) {
      if (!this.changed.size) return refuse(wrong)
      // Otherwise the agent could change only its answer, and the wrong code would reach the reviewer.
      await this.undoEdits()
      return refuse({ ...wrong, message: `${wrong.message} Your edits have been undone, because they kept the other code. Read the files again and start over.` })
    }
    if (!this.changed.size) return refuse({ rule: 'not-checked', message: 'Nothing has changed yet. Remove the flag with propose_change first.' })
    if (this.stillUsed.length) {
      return refuse({
        rule: 'still-used',
        message: `The code still reads the flag:\n${this.stillUsed.map((s) => `${s.file}:${s.line}: ${s.text}`).join('\n')}`,
      })
    }
    if (!this.check?.ok) return refuse({ rule: 'not-checked', message: 'The last edit has not passed run_typecheck.' })
    return { kind: 'finish', output: 'The run is over.', finish: { decision, reason, diff: await this.workspace.diff(), check: this.check } }
  }
}

/** Cuts these flags out of the flag files. */
export async function removeEntries(workspace: Workspace, files: string[], names: string[], { fields }: Config): Promise<void> {
  for (const file of files) await workspace.write(file, readerFor(file).remove(await workspace.read(file), names, fields))
}

/** Where the code reads a flag, or may. A name in a comment or a CSS class doesn't count. */
export const readsOf = (name: string, config: Config): Site[] => scanCode(config).usageOf(name).sites.filter((s) => s.how !== 'text')

function describe(flag: Flag): string {
  const age = flag.age.days === null ? 'age unknown' : `last changed ${flag.age.source === 'at-least' ? 'at least ' : ''}${flag.age.days} days ago${flag.age.source === 'estimated' ? ' (counted from the date it was added)' : ''}`
  const different = conflict(flag)
  const facts = flag.rollout === null ? `not in the main flag file, but ${different}` : `${inWords(flag.rollout)}, ${age}${different ? `, but ${different}` : ''}`
  return `${flag.name}: ${facts}${flag.permanent ? ', marked permanent (a kill switch)' : ''}`
}
