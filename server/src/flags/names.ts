import { basename, dirname, extname } from 'node:path'
import ts from 'typescript'

/** A flag name in pieces. null is a piece that is only known while the app runs. */
export type Name = (string | null)[]
export const isExact = (name: Name) => name.every((part) => part !== null)

/** How a list of names came about: the strings in it, and whether the app picks one of them while it runs. */
type Source = { strings: ts.Node[]; picked: boolean }

/** One place that asks for a flag, and every name it can ask for. */
export type Read = Source & { node: ts.Node; names: Name[] }

/**
 * Something that asks for the flag it is given: a flag function from the config, or a hook or component
 * that passes its own argument on to one. fn is null for the config's own functions, which match by name.
 * from is where it passes the argument on.
 */
type Reader = { name: string; index: number; prop: string | null; fn: ts.Node | null; from: ts.Node | null }

/** Calls that give back the function they got, such as memo(Gate). */
const wrappers = new Set(['memo', 'forwardRef', 'useCallback', 'observer'])
const maxNames = 200

type Expression = ts.Expression | undefined

function unwrap(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)
    ? unwrap(node.expression)
    : node
}

const calleeName = (node: ts.Expression): ts.Identifier | null =>
  ts.isIdentifier(node) ? node : ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name) ? node.name : null

const isWrapper = (node: ts.Node): node is ts.CallExpression => ts.isCallExpression(node) && wrappers.has(calleeName(node.expression)?.text ?? '')

/** The function inside memo(...) and the like. */
function core(node: ts.Expression): ts.Expression {
  const bare = unwrap(node)
  return isWrapper(bare) && bare.arguments[0] ? core(bare.arguments[0]) : bare
}

/** What a file is imported as when nobody says otherwise: Gate for Gate.jsx, for Gate/index.jsx and for Gate/src/index.jsx. */
function stem(path: string): string {
  const name = basename(path, extname(path))
  if (name !== 'index') return name
  const folder = dirname(path)
  return basename(basename(folder) === 'src' ? dirname(folder) : folder)
}

const listMethods = new Set(['map', 'flatMap', 'filter', 'find', 'some', 'every', 'forEach'])

/** Whether this is a call of the name: on(…), flags.on(…), on.call(…), names.map(on) or <On />. */
function isCalled(id: ts.Identifier): boolean {
  const node = ts.isPropertyAccessExpression(id.parent) && id.parent.name === id ? id.parent : id
  const { parent } = node
  if (ts.isCallExpression(parent)) return parent.expression === node || listMethods.has(calleeName(parent.expression)?.text ?? '')
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === node && ['call', 'apply', 'bind'].includes(parent.name.text)
  return (ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent)) && parent.tagName === node
}

const exported = (node: ts.Node) => ts.canHaveModifiers(node) && Boolean(ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))

export function openNames(checker: ts.TypeChecker, files: ts.SourceFile[], flagFunctions: string[]) {
  // What a name in the code stands for

  /** Where a name was declared, through any imports. null when that isn't in the code we have. */
  function declaration(id: ts.Identifier): ts.Declaration | null {
    let symbol = ts.isShorthandPropertyAssignment(id.parent) ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id)
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
    return symbol?.valueDeclaration ?? symbol?.declarations?.[0] ?? null
  }

  const constant = (node: ts.Node): node is ts.VariableDeclaration & { initializer: ts.Expression } =>
    ts.isVariableDeclaration(node) && Boolean(node.initializer) && Boolean(ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const)

  /** The expression that a constant, or one part of a constant object, was set to. */
  function valueOf(node: ts.Expression, depth: number): Expression {
    if (ts.isIdentifier(node)) {
      const found = declaration(node)
      if (!found) return undefined
      if (ts.isExportAssignment(found)) return found.expression
      if (constant(found) && ts.isIdentifier(found.name)) return found.initializer
      if (ts.isBindingElement(found) && ts.isVariableDeclaration(found.parent.parent) && constant(found.parent.parent) && !found.dotDotDotToken) {
        return partsOf(found.parent.parent.initializer, depth + 1)?.get((found.propertyName ?? found.name).getText())
      }
      return undefined
    }
    if (ts.isPropertyAccessExpression(node)) return partsOf(node.expression, depth + 1)?.get(node.name.text)
    if (ts.isElementAccessExpression(node)) {
      const [key, ...others] = namesOf(node.argumentExpression, depth + 1)
      return key && !others.length && isExact(key) ? partsOf(node.expression, depth + 1)?.get(key.join('')) : undefined
    }
    return undefined
  }

  /** Every part of a constant object, list, enum or imported module. null when some part of it isn't known. */
  function partsOf(node: ts.Expression, depth: number): Map<string, ts.Expression> | null {
    if (depth > 20) return null
    const bare = unwrap(node)
    const parts = new Map<string, ts.Expression>()
    if (ts.isObjectLiteralExpression(bare)) {
      for (const each of bare.properties) {
        if (ts.isShorthandPropertyAssignment(each)) parts.set(each.name.text, each.name)
        else if (ts.isPropertyAssignment(each) && !ts.isComputedPropertyName(each.name)) parts.set(ts.isIdentifier(each.name) ? each.name.text : (each.name as ts.StringLiteralLike).text, each.initializer)
        else if (ts.isSpreadAssignment(each)) {
          const more = partsOf(each.expression, depth + 1)
          if (!more) return null
          more.forEach((value, key) => parts.set(key, value))
        } else if (ts.isPropertyAssignment(each)) return null
      }
      return parts
    }
    if (ts.isArrayLiteralExpression(bare)) {
      if (bare.elements.some(ts.isSpreadElement)) return null
      bare.elements.forEach((each, i) => parts.set(String(i), each))
      return parts
    }
    if (ts.isCallExpression(bare) && bare.expression.getText() === 'Object.freeze' && bare.arguments[0]) return partsOf(bare.arguments[0], depth + 1)
    if (ts.isIdentifier(bare)) {
      const found = declaration(bare)
      if (found && ts.isEnumDeclaration(found)) {
        for (const each of found.members) if (each.initializer) parts.set(ts.isIdentifier(each.name) ? each.name.text : (each.name as ts.StringLiteral).text, each.initializer)
        return parts
      }
      if (found && ts.isSourceFile(found)) {
        const module = checker.getSymbolAtLocation(found)
        for (const symbol of module ? checker.getExportsOfModule(module) : []) {
          const real = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
          const value = real.valueDeclaration
          if (value && constant(value)) parts.set(symbol.name, value.initializer)
        }
        return parts
      }
    }
    const value = valueOf(bare, depth + 1)
    return value ? partsOf(value, depth + 1) : null
  }

  /** Every name that an expression can turn into. A name with only null in it means that nothing is known. */
  function namesOf(node: ts.Expression, depth = 0, source: Source = { strings: [], picked: false }): Name[] {
    const unknown: Name[] = [[null]]
    if (depth > 20) return unknown
    const oneOf = (nodes: ts.Expression[]) => {
      source.picked = true
      const found = nodes.flatMap((each) => namesOf(each, depth + 1, source))
      return found.length > maxNames ? unknown : found
    }
    const joined = (...pieces: Name[][]) => {
      return pieces.reduce((starts, ends) => (starts.length * ends.length > maxNames ? unknown : starts.flatMap((start) => ends.map((end) => [...start, ...end]))))
    }
    const bare = unwrap(node)
    if (ts.isStringLiteralLike(bare) || ts.isNumericLiteral(bare)) {
      source.strings.push(bare)
      return [[bare.text]]
    }
    if (ts.isTemplateExpression(bare)) {
      return joined([[bare.head.text]], ...bare.templateSpans.flatMap((span) => [namesOf(span.expression, depth + 1, source), [[span.literal.text]]]))
    }
    if (ts.isConditionalExpression(bare)) return oneOf([bare.whenTrue, bare.whenFalse])
    if (ts.isBinaryExpression(bare)) {
      const { PlusToken, BarBarToken, QuestionQuestionToken, AmpersandAmpersandToken } = ts.SyntaxKind
      const { kind } = bare.operatorToken
      if (kind === PlusToken) return joined(namesOf(bare.left, depth + 1, source), namesOf(bare.right, depth + 1, source))
      if (kind === BarBarToken || kind === QuestionQuestionToken) return oneOf([bare.left, bare.right])
      if (kind === AmpersandAmpersandToken) return namesOf(bare.right, depth + 1, source)
    }
    // Asking for nothing reads no flag.
    if ([ts.SyntaxKind.NullKeyword, ts.SyntaxKind.FalseKeyword].includes(bare.kind) || (ts.isIdentifier(bare) && bare.text === 'undefined')) return []
    const value = valueOf(bare, depth)
    if (value) return namesOf(value, depth + 1, source)
    // An unknown key of a known object can be any of its values.
    const parts = ts.isElementAccessExpression(bare) ? partsOf(bare.expression, depth + 1) : null
    return parts ? oneOf([...parts.values()]) : unknown
  }

  // Other names for the same reader

  /** id is the name it starts from, where a plain value can have that name too. key is for a part of an object. */
  type Alias = { file: ts.SourceFile; id: ts.Identifier | null; to: string; everywhere: boolean; key: boolean }
  /** By the name they start from, so that following one reader doesn't take a pass over all the code. */
  const aliases = new Map<string, Alias[]>()
  /** Every place that a name is written, in order. */
  const written = new Map<string, ts.Identifier[]>()
  const order = new Map<ts.Node, number>()
  const listed = <T>(map: Map<string, T[]>, key: string, value: T) => void (map.get(key)?.push(value) ?? map.set(key, [value]))
  /** Every name that something calls, and the props that a name is handed on as. */
  const called = new Set<string>()
  const handedOn = new Map<string, string[]>()
  const lazyImports: { node: ts.Node; stem: string }[] = []
  for (const file of files) {
    const alias = (from: string[], to: string, everywhere = false, id: ts.Identifier | null = null, key = false) => from.forEach((name) => listed(aliases, name, { file, id, to, everywhere, key }))
    const visit = (node: ts.Node) => {
      if (ts.isIdentifier(node)) {
        listed(written, node.text, node)
        order.set(node, order.size)
        if (isCalled(node)) called.add(node.text)
      }
      if (ts.isImportSpecifier(node) && node.propertyName) alias([node.propertyName.text], node.name.text)
      else if (ts.isExportSpecifier(node)) alias([(node.propertyName ?? node.name).text], node.name.text, true)
      else if (ts.isImportClause(node) && node.name) {
        // The file's own name counts too, because only the bundler may know where the path leads.
        const from = [stem((node.parent.moduleSpecifier as ts.StringLiteral).text)]
        const found = declaration(node.name)
        const real = found && ts.isExportAssignment(found) ? calleeName(core(found.expression))?.text : (found as ts.FunctionDeclaration | null)?.name?.getText()
        alias(real ? [...from, real] : from, node.name.text)
      } else if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name)) {
        const from = calleeName(core(node.initializer))
        if (from) alias([from.text], node.name.text, exported(node.parent.parent), from)
      } else if (ts.isBindingElement(node) && node.propertyName && ts.isIdentifier(node.name)) alias([node.propertyName.getText()], node.name.text)
      else if (ts.isPropertyAssignment(node)) {
        const from = calleeName(core(node.initializer))
        if (from) alias([from.text], node.name.getText(), true, from, true)
      } else if (ts.isShorthandPropertyAssignment(node)) alias([node.name.text], node.name.text, true, node.name, true)
      else if (ts.isJsxAttribute(node) && node.initializer && ts.isJsxExpression(node.initializer) && node.initializer.expression) {
        const from = calleeName(core(node.initializer.expression))
        if (from) listed(handedOn, from.text, node.name.getText())
      }
      else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText() === 'require') && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
        lazyImports.push({ node, stem: stem(node.arguments[0].text) })
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }

  /**
   * Whether the code calls something by this name, or by another name that this one is given. It looks one name
   * further and no more, because in a large app a longer chain soon ends at something unrelated that is called.
   */
  const leadsToCall = (name: string): boolean =>
    [name, ...(aliases.get(name) ?? []).filter(({ key }) => !key).map(({ to }) => to), ...(handedOn.get(name) ?? [])].some((each) => called.has(each))

  /** Whether a name holds a plain value that nothing can call, such as const isEnabled = isEnabled('new-table'). */
  function isPlain(id: ts.Identifier): boolean {
    const type = checker.getTypeAtLocation(id)
    const parts = type.isUnion() ? type.types : [type]
    const nothing = ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void
    const value = ts.TypeFlags.BooleanLike | ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike
    if (parts.some((t) => t.flags & value) && parts.every((t) => t.flags & (value | nothing))) return true
    const found = declaration(id)
    return Boolean(found && constant(found) && isPlainResult(found.initializer))
  }

  /** The same for an expression without a known type, going by how it is written. */
  function isPlainResult(node: ts.Expression): boolean {
    const bare = unwrap(node)
    const isFlagFunction = (each: ts.Expression) => flagFunctions.includes(calleeName(core(each))?.text ?? '')
    if (ts.isCallExpression(bare)) return isFlagFunction(bare.expression)
    if (ts.isPrefixUnaryExpression(bare) || ts.isLiteralExpression(bare) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(bare.kind)) return true
    const { BarBarToken, QuestionQuestionToken, AmpersandAmpersandToken } = ts.SyntaxKind
    // One of these comes out, so it can still be the function: ready ? config.useFlag : false.
    const either = ts.isConditionalExpression(bare) ? [bare.whenTrue, bare.whenFalse]
      : ts.isBinaryExpression(bare) && [BarBarToken, QuestionQuestionToken].includes(bare.operatorToken.kind as never) ? [bare.left, bare.right]
      : null
    if (either) return !either.some(isFlagFunction) && either.some(isPlainResult)
    return ts.isBinaryExpression(bare) && !(bare.operatorToken.kind === AmpersandAmpersandToken && isFlagFunction(bare.right))
  }

  /** Every place in the code where a name can stand for a reader, in order. */
  function placesOf(reader: Reader): ts.Identifier[] {
    const everywhere = new Set([reader.name])
    const local = new Map<ts.SourceFile, Set<string>>()
    // Grows while it runs, because one new name can lead to the next. No file means all of them.
    const names: { name: string; file: ts.SourceFile | null }[] = [{ name: reader.name, file: null }]
    for (const { name, file } of names) {
      for (const alias of aliases.get(name) ?? []) {
        if ((file && alias.file !== file) || everywhere.has(alias.to)) continue
        const here = local.get(alias.file) ?? new Set()
        if (here.has(alias.to) && !alias.everywhere) continue
        if ((alias.key && !leadsToCall(alias.to)) || (alias.id && isPlain(alias.id))) continue
        if (alias.everywhere) everywhere.add(alias.to)
        else local.set(alias.file, here.add(alias.to))
        names.push({ name: alias.to, file: alias.everywhere ? null : alias.file })
      }
    }
    const found = new Set(names.flatMap(({ name, file }) => (written.get(name) ?? []).filter((id) => !file || id.getSourceFile() === file)))
    return [...found].sort((a, b) => order.get(a)! - order.get(b)!).filter((id) => {
      if (isPlain(id)) return false
      if (!reader.fn || ts.isPropertyAccessExpression(id.parent)) return true
      // Another function that happens to have the same name.
      const declared = declaration(id)
      return !(declared && ts.isFunctionLike(declared) && declared !== reader.fn)
    })
  }

  // Every read

  const readers: Reader[] = flagFunctions.map((name) => ({ name, index: 0, prop: null, fn: null, from: null }))
  const reads: Read[] = []

  /** The hook or component that gets this value from its caller, when the value is passed on untouched. */
  function passedOn(node: ts.Expression, from: ts.Node): { reader: Reader | null; fallback: Expression } | null {
    const bare = unwrap(node)
    const id = ts.isIdentifier(bare) ? bare : ts.isPropertyAccessExpression(bare) && ts.isIdentifier(bare.expression) ? bare.expression : null
    const found = id && declaration(id)
    if (!found) return null
    let parameter: ts.Node = found
    let prop = ts.isPropertyAccessExpression(bare) ? bare.name.text : null
    let fallback: Expression
    if (ts.isBindingElement(found)) {
      if (prop || found.dotDotDotToken) return null
      prop = (found.propertyName ?? found.name).getText()
      fallback = found.initializer
      parameter = found.parent.parent
      // const { flag } = props
      if (ts.isVariableDeclaration(parameter) && parameter.initializer && ts.isIdentifier(parameter.initializer)) parameter = declaration(parameter.initializer) ?? parameter
    }
    if (!ts.isParameter(parameter) || parameter.dotDotDotToken) return null
    fallback ??= parameter.initializer && !prop ? parameter.initializer : undefined
    const fn = parameter.parent
    const name = nameOfFunction(fn)
    return { reader: name ? { name, prop, index: (fn.parameters as ts.NodeArray<ts.ParameterDeclaration>).indexOf(parameter), fn, from } : null, fallback }
  }

  function nameOfFunction(fn: ts.Node): string | null {
    if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name) return fn.name.getText()
    if (ts.isFunctionDeclaration(fn)) return stem(fn.getSourceFile().fileName)
    let holder = fn.parent
    while (isWrapper(holder) || ts.isParenthesizedExpression(holder)) holder = holder.parent
    if ((ts.isVariableDeclaration(holder) || ts.isPropertyAssignment(holder)) && ts.isIdentifier(holder.name)) return holder.name.text
    return ts.isExportAssignment(holder) ? stem(fn.getSourceFile().fileName) : null
  }

  function read(node: ts.Node, value: ts.Expression): void {
    const passed = passedOn(value, node)
    if (!passed?.reader) {
      const source: Source = { strings: [], picked: false }
      const names = namesOf(value, 0, source)
      reads.push({ ...source, node, names })
      return
    }
    const { reader, fallback } = passed
    if (!readers.some((r) => r.name === reader.name && ((r.fn === null && reader.index === 0) || (r.index === reader.index && r.prop === reader.prop)))) readers.push(reader)
    if (fallback) read(node, fallback)
  }
  const unknown = (node: ts.Node) => reads.push({ node, names: [[null]], strings: [], picked: false })

  function readCall(node: ts.CallExpression, { index, prop }: Reader): void {
    if (node.arguments.slice(0, index + 1).some(ts.isSpreadElement)) return void unknown(node)
    const argument = node.arguments[index]
    if (!argument) return
    if (!prop) return read(node, argument)
    const parts = partsOf(argument, 0)
    if (!parts) return void unknown(node)
    if (parts.has(prop)) read(node, parts.get(prop)!)
  }

  function readElement(node: ts.JsxOpeningElement | ts.JsxSelfClosingElement, { prop }: Reader): void {
    for (const each of node.attributes.properties) {
      if (ts.isJsxSpreadAttribute(each)) unknown(node)
      else if (each.name.getText() === prop && each.initializer) {
        const value = ts.isJsxExpression(each.initializer) ? each.initializer.expression : (each.initializer as ts.Expression)
        if (value) read(node, value)
      }
    }
  }

  /** Places where a name only declares, exports or renames something, which the aliases already cover. */
  function onlyNames(id: ts.Identifier): boolean {
    const { parent } = id
    if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent) || ts.isExportAssignment(parent) || ts.isShorthandPropertyAssignment(parent)) return true
    if (ts.isJsxClosingElement(parent) || ts.isTypeNode(parent) || ts.isTypeQueryNode(parent)) return true
    if ('name' in parent && parent.name === id && !ts.isPropertyAccessExpression(parent)) return true
    if (ts.isPropertyAccessExpression(parent)) return parent.expression === id ? !['call', 'apply', 'bind'].includes(parent.name.text) : onlyValue(parent)
    return onlyValue(id)
  }
  function onlyValue(node: ts.Expression): boolean {
    const { parent } = node
    if (isTested(node)) return true
    if (isWrapper(parent) || ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent)) return onlyValue(parent as ts.Expression)
    if (ts.isExportAssignment(parent)) return true
    if (ts.isBinaryExpression(parent)) return parent.left === node // Gate.displayName = '…', or module.exports.useFlag = …
    return (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) && parent.initializer === node
  }

  /** Whether the code only looks at whether it is there, as in "isEnabled ? a : b". */
  function isTested(node: ts.Expression): boolean {
    const { parent } = node
    if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.ExclamationToken
    if (ts.isConditionalExpression(parent)) return parent.condition === node
    if (ts.isBinaryExpression(parent)) return parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    return ts.isIfStatement(parent) && parent.expression === node
  }

  // The list grows while it runs, because a read can turn out to be a new hook or component.
  for (const reader of readers) {
    let used = false
    for (const node of placesOf(reader)) {
      const callee = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node
      const { parent } = callee
      const uses = !onlyNames(node)
      used ||= uses
      if (ts.isCallExpression(parent) && parent.expression === callee) readCall(parent, reader)
      else if ((ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent)) && parent.tagName === callee) {
        if (reader.prop) readElement(parent, reader)
      } else if (uses) unknown(node)
    }
    // lazy(() => import('./Gate')) gives the component a name that can't be followed.
    if (reader.fn) for (const { node, stem: name } of lazyImports) if (name === stem(reader.fn.getSourceFile().fileName)) unknown(node)
    // Something uses it in a way that can't be seen here, or it is dead code.
    if (!used && reader.from) unknown(reader.from)
  }

  return { reads, resolve: (node: ts.Expression) => namesOf(node) }
}
