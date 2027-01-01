import { extname } from 'node:path'
import { DomUtils, parseDocument } from 'htmlparser2'
import { findNodeAtLocation, parseTree, type Node, type ParseError } from 'jsonc-parser'
import { UserError } from '../errors.ts'
import type { FieldMap } from '../config.ts'
import type { FlagRecord } from '../types.ts'

export type FlagReader = {
  read(text: string, fields: FieldMap): FlagRecord[]
  /** Cuts the named entries out and leaves every other character as it was. */
  remove(text: string, names: string[], fields: FieldMap): string
}

/** An entry as it was found: its mapped values, and where it sits in the text. */
type Entry = { values: Partial<Record<keyof FieldMap, unknown>>; start: number; end: number }
type Span = [start: number, end: number]

/** The file can be read, but it has no flags where they should be. */
export class NoFlags extends UserError {}

export function readerFor(flagFile: string): FlagReader {
  const type = extname(flagFile).toLowerCase()
  if (type === '.json' || type === '.jsonc') return { read: (text, fields) => toRecords(jsonEntries(text, fields), fields), remove: removeJson }
  if (type === '.xml') return { read: (text, fields) => toRecords(xmlEntries(text, fields), fields), remove: removeXml }
  throw new UserError(`FlagSweep reads JSON or XML flag files, not ${flagFile}. Change "flagFile" in the config.`)
}

function toRecords(entries: Entry[], fields: FieldMap): FlagRecord[] {
  const seen = new Set<string>()
  return entries.map(({ values }) => {
    const name = typeof values.name === 'string' ? values.name : ''
    if (!name) throw new UserError(`An entry in the flag file has no "${fields.name}". Give every entry a name.`)
    if (seen.has(name)) throw new UserError(`The flag "${name}" is in the flag file twice. Keep one of them.`)
    seen.add(name)
    const bad = (field: string, value: unknown, wanted: string) =>
      new UserError(`The flag "${name}" has ${value === undefined ? `no "${field}"` : `"${field}" set to ${JSON.stringify(value)}`}. Use ${wanted}.`)

    const raw = values.rollout
    const rollout = raw === true || raw === 'on' ? 100 : raw === false || raw === 'off' ? 0 : raw
    if (typeof rollout !== 'number' || !(rollout >= 0 && rollout <= 100)) throw bad(fields.rollout, raw, 'a number from 0 to 100, true, false, "on" or "off"')

    const date = (key: 'addedAt' | 'changedAt') => {
      const value = values[key]
      if (value === undefined || value === null || value === '') return undefined
      if (typeof value !== 'string' || !isDate(value)) throw bad(fields[key]!, value, 'a date such as 2026-03-04')
      return value
    }
    const permanent = values.permanent ?? false
    if (![true, false, 'true', 'false'].includes(permanent as boolean)) throw bad(fields.permanent!, permanent, 'true or false')

    const record: FlagRecord = { name, rollout, permanent: permanent === true || permanent === 'true' }
    const addedAt = date('addedAt')
    const changedAt = date('changedAt')
    if (addedAt) record.addedAt = addedAt
    if (changedAt) record.changedAt = changedAt
    return record
  })
}

function isDate(value: string) {
  const day = /^(\d{4}-\d{2}-\d{2})([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(value)?.[1]
  // A day such as 31 February parses, but comes back as a different day.
  return Boolean(day) && !Number.isNaN(Date.parse(value)) && new Date(`${day}T00:00:00Z`).toISOString().startsWith(day!)
}

// ── JSON ─────────────────────────────────────────────────────────────────

const byteOrderMark = (text: string) => (text.startsWith('\uFEFF') ? 1 : 0)

/** The entries, with offsets into the text as given. */
function jsonEntries(text: string, fields: FieldMap): Entry[] {
  const skip = byteOrderMark(text)
  const errors: ParseError[] = []
  const root = parseTree(text.slice(skip), errors, { allowTrailingComma: true })
  if (errors.length || !root) {
    const at = errors[0]
    throw new UserError(`The flag file is not valid JSON.${at ? ` Line ${lineOf(text, at.offset + skip)} has a mistake.` : ''} Fix it and try again.`)
  }
  return entryNodes(root, fields.flags).map(({ node, value, key }) => {
    const span = { start: node.offset + skip, end: node.offset + skip + node.length }
    // "my-flag": true, with the rollout as its only value.
    if (key !== undefined && value.type !== 'object') return { values: { name: key, rollout: plainValue(value) }, ...span }
    if (value.type !== 'object') throw new UserError(`Line ${lineOf(text, value.offset + skip)} of the flag file is not a flag entry. Each entry needs to be an object.`)
    const own = new Map(value.children!.map((p) => [p.children![0]!.value as string, plainValue(p.children![1]!)]))
    const values: Entry['values'] = {}
    for (const [field, label] of Object.entries(fields)) values[field as keyof FieldMap] = own.get(label)
    values.name ??= key
    return { values, ...span }
  })
}

type EntryNode = { node: Node; value: Node; key?: string }

function entryNodes(root: Node, place: string | undefined): EntryNode[] {
  const listed = (list: Node): EntryNode[] => list.children!.map((node) => ({ node, value: node }))
  const keyed = (object: Node) =>
    object.children!.map((p) => ({ node: p, key: p.children![0]!.value as string, value: p.children![1]! })).filter((p) => !p.key.startsWith('$'))

  if (place) {
    const flags = findNodeAtLocation(root, place.split('.'))
    if (flags?.type === 'array') return listed(flags)
    if (flags?.type === 'object') return keyed(flags)
    throw new NoFlags(`The flag file has no "${place}" with flags in it. Fix "fields.flags" in the config.`)
  }
  if (root.type === 'array') return listed(root)
  if (root.type === 'object') {
    const entries = keyed(root)
    const lists = entries.filter((p) => p.value.type === 'array' && p.value.children!.every((c) => c.type === 'object'))
    if (lists.length === 1) return listed(lists[0]!.value)
    const all = (...types: Node['type'][]) => entries.every((p) => types.includes(p.value.type))
    if (all('object') || all('boolean', 'number')) return entries
  }
  throw new UserError(
    'The flag file needs to be a list of flags, an object with one list, or an object keyed by flag name. If the flags are only one part of it, name that part in "fields.flags" in the config.',
  )
}

const plainValue = (node: Node): unknown => (node.type === 'array' || node.type === 'object' ? `a ${node.type}` : node.value)

function removeJson(text: string, names: string[], fields: FieldMap): string {
  const entries = jsonEntries(text, fields)
  const gone = entries.map((e) => names.includes(e.values.name as string))
  const cuts: Span[] = []
  entries.forEach((entry, i) => {
    if (!gone[i]) return
    const comma = commaAfter(text, entry.end)
    // The comma goes with the entry when nothing but spaces is between them.
    const joined = comma !== null && /^[ \t]*$/.test(text.slice(entry.end, comma))
    cuts.push(cutEntry(text, entry.start, joined ? comma + 1 : entry.end, joined))
    if (comma !== null && !joined) cuts.push([comma, comma + 1])
  })

  // Without a trailing comma, cutting the last entry leaves the one before it with a comma too many.
  const lastKept = gone.lastIndexOf(false)
  if (lastKept >= 0 && gone.at(-1) && commaAfter(text, entries.at(-1)!.end) === null) {
    const comma = commaAfter(text, entries[lastKept]!.end)!
    const gap = /^[ \t]*/.exec(text.slice(comma + 1))![0].length
    cuts.push([comma, cuts.some(([start]) => start === comma + 1 + gap) ? comma + 1 + gap : comma + 1])
  }
  return cutOut(text, cuts)
}

/** Where the comma after an entry is, looking past spaces and comments. */
function commaAfter(text: string, from: number): number | null {
  const between = /(\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/y
  between.lastIndex = from
  between.exec(text)
  return text[between.lastIndex] === ',' ? between.lastIndex : null
}

// ── XML ──────────────────────────────────────────────────────────────────

function xmlEntries(text: string, fields: FieldMap): Entry[] {
  const document = parseDocument(text, { xmlMode: true, withStartIndices: true, withEndIndices: true })
  const elements = DomUtils.findAll(() => true, document.children)
  const value = (element: (typeof elements)[number], label: string) => {
    if (Object.hasOwn(element.attribs, label)) return element.attribs[label]
    const child = element.children.find((c) => 'name' in c && c.name === label)
    return child && DomUtils.textContent(child).trim()
  }
  // Siblings of an entry with the same tag are entries too, so that a missing field is reported and not skipped.
  const kinds = new Set(elements.filter((e) => value(e, fields.name) !== undefined && value(e, fields.rollout) !== undefined).map((e) => `${depth(e)} ${e.name}`))

  return elements.filter((e) => kinds.has(`${depth(e)} ${e.name}`)).map((element) => {
    const values: Entry['values'] = {}
    for (const [field, label] of Object.entries(fields)) values[field as keyof FieldMap] = value(element, label)
    // Everything in XML is text, so numbers and booleans are read from it.
    const rollout = values.rollout as string | undefined
    if (rollout !== undefined && /^\d+(\.\d+)?$/.test(rollout)) values.rollout = Number(rollout)
    else if (rollout === 'true' || rollout === 'false') values.rollout = rollout === 'true'
    return { values, start: element.startIndex!, end: element.endIndex! + 1 }
  })
}

const depth = (node: { parent: unknown }): number => (node.parent ? 1 + depth(node.parent as { parent: unknown }) : 0)

function removeXml(text: string, names: string[], fields: FieldMap): string {
  const cuts = xmlEntries(text, fields)
    .filter((e) => names.includes(e.values.name as string))
    .map((e) => cutEntry(text, e.start, e.end, false))
  return cutOut(text, cuts)
}

// ── Cutting ──────────────────────────────────────────────────────────────

/** The whole lines, when the entry has them to itself. Otherwise the entry, and the spaces that would be left over. */
function cutEntry(text: string, start: number, end: number, hasComma: boolean): Span {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1
  const startsLine = /^[ \t\uFEFF]*$/.test(text.slice(lineStart, start))
  const rest = /[ \t\r]*(\n|$)/y
  rest.lastIndex = end
  if (startsLine && rest.test(text)) return [Math.max(lineStart, byteOrderMark(text)), rest.lastIndex]
  return [start, hasComma || startsLine ? end + /^[ \t]*/.exec(text.slice(end))![0].length : end]
}

const cutOut = (text: string, cuts: Span[]) =>
  cuts.sort((a, b) => b[0] - a[0]).reduce((out, [start, end]) => out.slice(0, start) + out.slice(end), text)

const lineOf = (text: string, offset: number) => text.slice(0, offset).split('\n').length
