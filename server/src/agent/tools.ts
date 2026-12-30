import { Ajv, type ValidateFunction } from 'ajv'
import type { Config } from '../config.ts'
import { listFlags, readerFor } from '../flags/index.ts'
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
    description: 'Ends the run with your decision. keep_on and keep_off need an edited copy that passed run_typecheck. leave and hand_over drop any edits.',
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

export type Finish = { decision: Decision; reason: string; diff: string | null; check: CheckResult | null }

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
  private changed = false
  private flagFileBefore: string | null = null
  private check: CheckResult | null = null
  /** Places that still read the flag after the last edit. */
  private stillUsed: Site[] = []

  constructor(
    private readonly flag: Flag,
    private readonly list: FlagList,
    private readonly workspace: Workspace,
    private readonly config: Config,
    private readonly now: Date,
  ) {}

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
    const flag = inFile.find((f) => f.name === name)
    const similar = inFile.filter((f) => f.name !== name && distance(f.name, name) <= 3)
    return ok([
      flag ? describe(flag) : `"${name}" isn't in the flag file.`,
      similar.length ? `Similar names in the flag file:\n${similar.map(describe).join('\n')}` : '',
    ].filter(Boolean).join('\n\n'))
  }

  private async searchCode(wanted: string): Promise<ToolResult> {
    const found: string[] = []
    for (const path of this.workspace.files()) {
      if (path === this.config.flagFile) continue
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
    if (file === this.config.flagFile) return error('Use list_flags to look at the flag file.')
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
    const deleted: string[] = []
    for (const path of removals) {
      const file = this.editable(path)
      if (typeof file !== 'string') return file
      deleted.push(file)
    }

    this.baseline ??= checkCode(this.workspace.target, this.config.source)
    await this.baseline
    signal.throwIfAborted()
    for (const [file, content] of next) await this.workspace.write(file, content)
    for (const file of deleted) await this.workspace.delete(file)
    this.changed = true
    this.check = null
    await this.updateFlagFile()

    const calls = this.stillUsed
    const note = calls.length ? `\n\nThe code still reads the flag here:\n${calls.map((s) => `${s.file}:${s.line}: ${s.text}`).join('\n')}` : ''
    return ok(`Done. The difference so far:\n\n${await this.workspace.diff()}${note}\n\nNext, run run_typecheck.`)
  }

  /** The file to edit, or the answer that says why it can't be edited. */
  private editable(path: string): string | ToolResult {
    const file = this.workspace.find(path)
    if (file === this.config.flagFile) return refuse({ rule: 'outside', message: "The server edits the flag file for you. Leave it out and send the other edits." })
    if (file && this.config.source.some((folder) => file.startsWith(`${folder}/`))) return file
    if (file) return refuse({ rule: 'outside', message: `You can only change files in ${this.config.source.join(', ')}, not ${file}.` })
    return error(`There is no file ${path}, so nothing was changed.`)
  }

  /** Looks for what still reads the flag, then takes its entry out of the flag file. */
  private async updateFlagFile(): Promise<void> {
    const { flagFile, fields } = this.config
    // A name built at runtime can only be matched while the entry is there, so put it back to look.
    this.flagFileBefore ??= await this.workspace.read(flagFile)
    await this.workspace.write(flagFile, this.flagFileBefore)
    const after = await listFlags({ ...this.config, target: this.workspace.target }, this.now)
    const sites = after.flags.find((f) => f.name === this.flag.name)?.usage.sites ?? []
    this.stillUsed = sites.filter((s) => s.how !== 'text')
    await this.workspace.write(flagFile, readerFor(flagFile).remove(this.flagFileBefore, [this.flag.name], fields))
  }

  private async runTypecheck(signal: AbortSignal): Promise<ToolResult> {
    if (!this.changed) return error('There is nothing to check yet. Use propose_change first.')
    const errors = newErrors(await this.baseline!, await checkCode(this.workspace.target, this.config.source, signal))
    this.check = { ok: errors.length === 0, language: this.list.language, errors }
    return ok(errors.length ? `Your edits caused ${errors.length} new ${errors.length === 1 ? 'error' : 'errors'}:\n${errors.slice(0, 30).join('\n')}` : 'No new errors.')
  }

  private async finish({ decision, reason }: { decision: Decision; reason: string }): Promise<ToolResult> {
    if (decision === 'leave' || decision === 'hand_over') {
      return { kind: 'finish', output: 'The run is over.', finish: { decision, reason, diff: null, check: null } }
    }
    const refusal = mayRemove(this.flag, this.config.staleDays) ?? rightBranch(this.flag, decision)
    if (refusal) return refuse(refusal)
    if (!this.changed) return refuse({ rule: 'not-checked', message: 'Nothing has changed yet. Remove the flag with propose_change first.' })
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

function describe(flag: Flag): string {
  const age = flag.age.days === null ? 'age unknown' : `last changed ${flag.age.days} days ago${flag.age.source === 'estimated' ? ' (counted from the date it was added)' : ''}`
  return `${flag.name}: on for ${flag.rollout}% of users, ${age}${flag.permanent ? ', marked permanent' : ''}`
}

/** How many letters to add, drop or change to get from one name to the other. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    row = next
  }
  return row[b.length]!
}
