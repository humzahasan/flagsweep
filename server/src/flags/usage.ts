import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { extname, join, relative, sep } from 'node:path'
import ts from 'typescript'
import { UserError } from '../app.ts'
import type { Config } from '../config.ts'
import type { Language, Site, Usage } from '../types.ts'

const kinds: Record<string, ts.ScriptKind> = {
  '.js': ts.ScriptKind.JSX, '.jsx': ts.ScriptKind.JSX, '.mjs': ts.ScriptKind.JS, '.cjs': ts.ScriptKind.JS,
  '.ts': ts.ScriptKind.TS, '.tsx': ts.ScriptKind.TSX,
}

type SourceFile = { path: string; text: string; lines: string[] }
/** A line in a file, counted from 0. */
type Place = { file: SourceFile; at: number }

function sourceFiles(config: Config): SourceFile[] {
  const root = realpathSync(config.target)
  const seen = new Set<string>()
  const files: SourceFile[] = []
  const walk = (path: string) => {
    let real: string
    try {
      real = realpathSync(path)
    } catch {
      return // a link to nothing
    }
    const parts = relative(root, real).split(sep)
    if (parts[0] === '..' || parts.includes('node_modules') || seen.has(real)) return
    seen.add(real)
    if (statSync(real).isDirectory()) return readdirSync(path).sort().forEach((name) => walk(join(path, name)))
    if (!(extname(path) in kinds)) return
    const text = readFileSync(real, 'utf8')
    files.push({ path: relative(config.target, path).split(sep).join('/'), text, lines: text.split('\n') })
  }
  for (const folder of config.source) {
    const path = join(config.target, folder)
    // Carrying on without it would make every flag in it look unused.
    if (!existsSync(path)) throw new UserError(`There is no source folder "${folder}" in the target. Fix "source" in the config.`)
    walk(path)
  }
  return files
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** What a name built from fixed text and values can turn into, or null when no text is fixed. */
function namePattern(node: ts.Expression): RegExp | null {
  // null stands for a part that is only known at runtime.
  const parts = (part: ts.Expression): (string | null)[] => {
    if (ts.isStringLiteralLike(part)) return [part.text]
    if (ts.isTemplateExpression(part)) return [part.head.text, ...part.templateSpans.flatMap((span) => [null, span.literal.text])]
    if (ts.isBinaryExpression(part) && part.operatorToken.kind === ts.SyntaxKind.PlusToken) return [...parts(part.left), ...parts(part.right)]
    return [null]
  }
  const found = parts(node)
  return found.some(Boolean) ? new RegExp(`^${found.map((p) => (p === null ? '.*' : escape(p))).join('')}$`) : null
}

function unwrap(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)
    ? unwrap(node.expression)
    : node
}

const inAttribute = (node: ts.Node) => ts.isJsxAttribute(node.parent) || (ts.isJsxExpression(node.parent) && ts.isJsxAttribute(node.parent.parent))

/** How the code reads each name, and which names it asks for directly. */
export function scanCode(config: Config): { language: Language; asked: string[]; usageOf: (name: string) => Usage } {
  const files = sourceFiles(config)
  const calls = new Map<string, Place[]>()
  const patterns: (Place & { pattern: RegExp })[] = []
  /** Strings and object keys that a runtime lookup could take a name from. */
  const strings = new Map<string, Place[]>()
  /** True once some call gets a name that the code doesn't write out. */
  let lookedUp = false
  const add = (map: Map<string, Place[]>, name: string, place: Place) => map.set(name, [...(map.get(name) ?? []), place])

  for (const file of files) {
    const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, kinds[extname(file.path)])
    const place = (node: ts.Node): Place => ({ file, at: source.getLineAndCharacterOfPosition(node.getStart(source)).line })
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && node.arguments.length) {
        const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression
        if (ts.isIdentifier(callee) && config.flagFunctions.includes(callee.text)) {
          const argument = unwrap(node.arguments[0])
          if (ts.isStringLiteralLike(argument)) {
            add(calls, argument.text, place(node))
            visit(node.expression)
            return node.arguments.slice(1).forEach(visit)
          }
          const pattern = namePattern(argument)
          if (pattern) patterns.push({ pattern, ...place(node) })
          if (!pattern || !ts.isTemplateExpression(argument)) lookedUp = true
        }
      }
      if (ts.isStringLiteralLike(node) && !inAttribute(node)) add(strings, node.text, place(node))
      else if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && ts.isIdentifier(node.name)) add(strings, node.name.text, place(node))
      ts.forEachChild(node, visit)
    }
    visit(source)
  }

  /** Every line that holds the name, in any way at all. */
  const mentions = (name: string): Place[] =>
    files.flatMap((file) => (file.text.includes(name) ? file.lines.flatMap((line, at) => (line.includes(name) ? [{ file, at }] : [])) : []))

  return {
    language: files.some((f) => /\.tsx?$/.test(f.path)) ? 'typescript' : 'javascript',
    asked: [...calls.keys()],
    usageOf(name) {
      const sites = new Map<string, Site>()
      // The strongest kind comes first, so a line is listed once, with that kind.
      const addSites = (how: Site['how'], places: Place[]) => {
        for (const { file, at } of places.sort((a, b) => a.file.path.localeCompare(b.file.path) || a.at - b.at)) {
          const key = `${file.path}:${at}`
          if (!sites.has(key)) sites.set(key, { file: file.path, line: at + 1, text: file.lines[at].trim().slice(0, 200), how })
        }
      }
      const built = [...patterns.filter((p) => p.pattern.test(name)), ...(lookedUp ? (strings.get(name) ?? []) : [])]
      const called = calls.get(name) ?? []
      addSites('pattern', built)
      addSites('call', called)
      addSites('text', mentions(name))
      const all = [...sites.values()]
      const kind = built.length ? 'dynamic' : called.length ? 'direct' : all.length ? 'text' : 'none'
      // Calls first, so the first site shown is where the flag is really read.
      return { kind, sites: [...all.filter((s) => s.how === 'call'), ...all.filter((s) => s.how === 'pattern'), ...all.filter((s) => s.how === 'text')] }
    },
  }
}
