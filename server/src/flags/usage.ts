import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, type BigIntStats } from 'node:fs'
import { dirname, extname, join, relative, sep } from 'node:path'
import ts from 'typescript'
import { inSource, type Config } from '../config.ts'
import { UserError } from '../errors.ts'
import { projectSettings } from '../project.ts'
import type { Language, Site, Usage } from '../types.ts'
import { flagFiles } from './files.ts'
import { isExact, openNames, type Name } from './names.ts'

const codeKinds: Record<string, ts.ScriptKind> = {
  '.js': ts.ScriptKind.JSX, '.jsx': ts.ScriptKind.JSX, '.mjs': ts.ScriptKind.JS, '.cjs': ts.ScriptKind.JS,
  '.ts': ts.ScriptKind.TS, '.tsx': ts.ScriptKind.TSX, '.mts': ts.ScriptKind.TS, '.cts': ts.ScriptKind.TS,
}
/** Files that can name a flag, but that aren't read as code. */
const textKinds = new Set(['.json', '.jsonc', '.mdx', '.html', '.vue', '.svelte', '.astro', '.yml', '.yaml', '.graphql', '.gql'])

/** Tests and mocks. They look flags up in roundabout ways, but the app never reads a flag through them. */
const isTest = (path: string) => /(^|\/)(tests?|__tests__|__mocks__)\/|\.(test|spec)\.[^/]+$/.test(path)

type SourceFile = { path: string; text: string; lines: string[]; code: ts.SourceFile | null }
/** A line in a file, counted from 0. */
type Place = { file: SourceFile; at: number }

/** Goes through every file that counts as source: its path inside the target, where it really is, and its state on disk. */
function eachSourceFile(config: Config, found: (own: string, real: string, stat: BigIntStats) => void): void {
  const root = realpathSync(config.target)
  const listed = new Set(flagFiles(config).map((path) => join(root, path)))
  const seen = new Set<string>()
  const walk = (path: string) => {
    let real: string
    try {
      real = realpathSync(path)
    } catch {
      return // a link to nothing
    }
    const inTarget = relative(root, real).split(sep)
    if (inTarget[0] === '..' || seen.has(real) || listed.has(real)) return
    seen.add(real)
    const own = relative(config.target, path).split(sep).join('/')
    if (own && !config.source.includes(own) && !inSource(config, own)) return
    const stat = statSync(real, { bigint: true })
    if (stat.isDirectory()) readdirSync(path).sort().forEach((name) => walk(join(path, name)))
    else if (extname(path) in codeKinds || textKinds.has(extname(path))) found(own, real, stat)
  }
  for (const folder of config.source) {
    const path = join(config.target, folder)
    // Carrying on without it would make every flag in it look unused.
    if (!existsSync(path)) throw new UserError(`There is no source folder "${folder}" in the target. Fix "source" in the config.`)
    walk(path)
  }
}

function sourceFiles(config: Config): SourceFile[] {
  const files: SourceFile[] = []
  eachSourceFile(config, (path, real) => {
    const kind = codeKinds[extname(path)]
    const text = readFileSync(real, 'utf8')
    const code = kind === undefined ? null : ts.createSourceFile(join(config.target, path), text, ts.ScriptTarget.Latest, true, kind)
    files.push({ path, text, lines: text.split('\n'), code })
  })
  return files
}

/** Changes when any source file does, or when a file comes or goes. */
function stateOf(config: Config): string {
  const hash = createHash('sha256').update(JSON.stringify([config.target, config.source, flagFiles(config), config.flagFunctions]))
  eachSourceFile(config, (own, _real, { ctimeNs, size, ino }) => hash.update(`${own}\n${ctimeNs} ${size} ${ino}\n`))
  // The project's settings say where an import path leads, and they can build on others in the folder above.
  for (const folder of [config.target, dirname(config.target)]) {
    for (const name of readdirSync(folder).filter((each) => /^[jt]sconfig.*\.json$/.test(each))) {
      hash.update(`${name} ${statSync(join(folder, name), { bigint: true }).ctimeNs}\n`)
    }
  }
  return hash.digest('hex')
}

/** Links every name in the code to where it was declared. It checks no types, so it is quick. */
function nameChecker(config: Config, files: SourceFile[]): ts.TypeChecker {
  const byPath = new Map(files.flatMap(({ code }) => (code ? [[code.fileName, code] as const] : [])))
  const own = projectSettings(config.target, (file) => byPath.has(file))?.options ?? {}
  const host: ts.CompilerHost = {
    fileExists: (path) => byPath.has(path),
    readFile: (path) => byPath.get(path)?.text,
    getSourceFile: (path) => byPath.get(path),
    getDefaultLibFileName: () => 'lib.d.ts',
    getCurrentDirectory: () => config.target,
    getCanonicalFileName: (path) => path,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    writeFile: () => {},
  }
  const paths = { ...(own.baseUrl && { baseUrl: own.baseUrl }), ...(own.paths && { paths: own.paths, pathsBasePath: own.pathsBasePath }) }
  return ts.createProgram([...byPath.keys()], {
    ...paths,
    allowJs: true, noLib: true, types: [], jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.Latest,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, allowImportingTsExtensions: true, noEmit: true,
  }, host).getTypeChecker()
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const toPattern = (name: Name) => new RegExp(`^${name.map((part) => (part === null ? '.*' : escape(part))).join('')}$`)

/** Attributes that never hold a flag. */
const styling = new Set(['className', 'class', 'id', 'style', 'htmlFor'])

/** The JSX attribute that a string is the value of, or null. */
function attributeOf(node: ts.Node): string | null {
  const holder = ts.isJsxExpression(node.parent) ? node.parent.parent : node.parent
  return ts.isJsxAttribute(holder) ? holder.name.getText() : null
}
const inStyling = (node: ts.Node) => {
  for (let at: ts.Node | undefined = node; at && !ts.isStatement(at); at = at.parent) {
    if (ts.isJsxAttribute(at)) return styling.has(at.name.getText())
  }
  return false
}

export type CodeScan = { language: Language; asked: string[]; usageOf: (name: string) => Usage }

/** How the code reads each name, and which names it asks for. */
export function scanCode(config: Config): CodeScan {
  const files = sourceFiles(config)
  const code = files.flatMap(({ code }) => (code ? [code] : []))
  const byName = new Map(files.map((file) => [file.code?.fileName, file]))
  const place = (node: ts.Node): Place => {
    const source = node.getSourceFile()
    return { file: byName.get(source.fileName)!, at: source.getLineAndCharacterOfPosition(node.getStart(source)).line }
  }
  const names = openNames(nameChecker(config, files), code, config.flagFunctions)

  const add = (map: Map<string, Place[]>, name: string, at: Place) => map.set(name, [...(map.get(name) ?? []), at])
  const calls = new Map<string, Place[]>()
  const asked = new Set<string>()
  const chosen = new Map<string, Place[]>()
  const patterns: (Place & { pattern: RegExp })[] = []
  /** The first place that asks for a flag by a name that can't be worked out. */
  let lookup: Place | null = null
  const counted = new Set<ts.Node>()
  for (const read of names.reads) {
    const at = place(read.node)
    if (!read.names.length) continue
    const inTest = isTest(at.file.path)
    if (inTest && (read.picked || !read.names.every(isExact))) continue
    if (read.names.some((name) => name.every((part) => part === null))) lookup ??= at
    if (!read.picked && isExact(read.names[0]!)) {
      add(calls, read.names[0]!.join(''), at)
      if (!inTest) asked.add(read.names[0]!.join(''))
      read.strings.forEach((node) => counted.add(node))
      continue
    }
    for (const name of read.names) {
      if (isExact(name)) {
        add(chosen, name.join(''), at)
        asked.add(name.join(''))
      } else if (name.some((part) => part !== null)) patterns.push({ pattern: toPattern(name), ...at })
    }
  }

  /** Strings that are written out somewhere other than in a read, and the object keys among them. */
  const strings = new Map<string, Place[]>()
  const attributes = new Map<string, Place[]>()
  const keys = new Map<string, Place[]>()
  /** Text that is put together from pieces, anywhere. */
  const built: { pattern: RegExp; node: ts.Node }[] = []
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) return
    if (ts.isStringLiteralLike(node)) {
      if (!counted.has(node) && !inStyling(node)) add(attributeOf(node) ? attributes : strings, node.text, place(node))
    } else if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && ts.isIdentifier(node.name)) {
      add(keys, node.name.text, place(node))
    } else if ((ts.isTemplateExpression(node) || (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)) && !inStyling(node)) {
      for (const name of names.resolve(node)) {
        // Two letters at least, or "${a}-${b}" would stand for every flag there is.
        if (!isExact(name) && name.some((part) => part && /[a-z\d].*[a-z\d]/i.test(part))) built.push({ pattern: toPattern(name), node })
      }
    }
    ts.forEachChild(node, visit)
  }
  code.forEach(visit)
  for (const file of files.filter((f) => !f.code)) {
    file.lines.forEach((line, at) => {
      for (const [, text] of line.matchAll(/["'`]([^"'`]+)["'`]/g)) add(strings, text!, { file, at })
    })
  }

  /** Every line that holds the name, in any way at all. */
  const mentions = (name: string): Place[] =>
    files.flatMap((file) => (file.text.includes(name) ? file.lines.flatMap((line, at) => (line.includes(name) ? [{ file, at }] : [])) : []))
  const where = ({ file, at }: Place) => `${file.path}:${at + 1}`

  const typed = code.filter((f) => /\.[mc]?tsx?$/.test(f.fileName) && !f.isDeclarationFile).length
  return {
    language: typed > code.length / 2 ? 'typescript' : 'javascript',
    asked: [...asked],
    usageOf(name) {
      const sites = new Map<string, Site>()
      // The strongest kind comes first, so a line is listed once, with that kind.
      const addSites = (how: Site['how'], places: Place[]) => {
        for (const { file, at } of places.sort((a, b) => a.file.path.localeCompare(b.file.path) || a.at - b.at)) {
          const key = `${file.path}:${at}`
          if (!sites.has(key)) sites.set(key, { file: file.path, line: at + 1, text: file.lines[at]!.trim().slice(0, 200), how })
        }
      }
      const written = strings.get(name) ?? []
      addSites('pattern', [...patterns.filter((p) => p.pattern.test(name)), ...(chosen.get(name) ?? []), ...(lookup ? [...written, ...(keys.get(name) ?? [])].filter(({ file }) => !isTest(file.path)) : [])])
      const dynamic = sites.size > 0
      addSites('call', calls.get(name) ?? [])
      addSites('string', [...written, ...(attributes.get(name) ?? [])])
      const direct = sites.size > 0
      addSites('text', mentions(name))
      const kind = dynamic ? 'dynamic' : direct ? 'direct' : sites.size ? 'text' : 'none'
      // Strongest first, so the first site shown is the one that explains the kind.
      const rank = ['pattern', 'call', 'string', 'text']
      const usage: Usage = { kind, sites: [...sites.values()].sort((a, b) => rank.indexOf(a.how) - rank.indexOf(b.how)), doubt: null }
      if (kind !== 'none') return usage
      const maker = built.find((each) => each.pattern.test(name))
      if (maker) usage.doubt = `${where(place(maker.node))} could put this name together`
      else if (lookup) usage.doubt = `${where(lookup)} looks up a flag by a name that can’t be worked out`
      return usage
    },
  }
}

export type CodeAnswers = { language: Language; asked: string[]; usage: Map<string, Usage> }
let last: { state: string; answers: CodeAnswers } | null = null

/**
 * What scanCode says about these names and every name the code asks for. Reading a large app takes a while, so the last
 * answers are kept until a file changes. Only the answers: the code itself can take gigabytes.
 */
export function answersFor(config: Config, names: string[]): CodeAnswers {
  const state = stateOf(config) + JSON.stringify(names)
  if (last?.state === state) return last.answers
  const { language, asked, usageOf } = scanCode(config)
  const answers = { language, asked, usage: new Map([...names, ...asked].map((name) => [name, usageOf(name)])) }
  last = { state, answers }
  return answers
}
