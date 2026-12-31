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

/** What a file is imported as when nobody says otherwise: Gate for Gate.jsx and for Gate/index.jsx. */
function stem(path: string): string {
  const name = basename(path, extname(path))
  return name === 'index' ? basename(dirname(path)) : name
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

  type Alias = { file: ts.SourceFile; from: string[]; to: string; everywhere: boolean }
  const aliases: Alias[] = []
  const lazyImports: { node: ts.Node; stem: string }[] = []
  for (const file of files) {
    const alias = (from: string[], to: string, everywhere = false) => aliases.push({ file, from, to, everywhere })
    const visit = (node: ts.Node) => {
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
        if (from) alias([from.text], node.name.text, exported(node.parent.parent))
      } else if (ts.isBindingElement(node) && node.propertyName && ts.isIdentifier(node.name)) alias([node.propertyName.getText()], node.name.text)
      else if (ts.isPropertyAssignment(node) && calleeName(core(node.initializer))) alias([calleeName(core(node.initializer))!.text], node.name.getText(), true)
      else if (ts.isShorthandPropertyAssignment(node)) alias([node.name.text], node.name.text, true)
      else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText() === 'require') && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
        lazyImports.push({ node, stem: stem(node.arguments[0].text) })
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }

  /** Whether a name in a file can stand for a reader. */
  function nameTest(reader: Reader): (id: ts.Identifier) => boolean {
    const everywhere = new Set([reader.name])
    const local = new Set<string>()
    const key = (file: ts.SourceFile, name: string) => `${file.fileName}\n${name}`
    for (let size = -1; size !== everywhere.size + local.size; ) {
      size = everywhere.size + local.size
      for (const { file, from, to, everywhere: shared } of aliases) {
        if (!from.some((name) => everywhere.has(name) || local.has(key(file, name)))) continue
        if (shared) everywhere.add(to)
        else local.add(key(file, to))
      }
    }
    return (id) => {
      if (!everywhere.has(id.text) && !local.has(key(id.getSourceFile(), id.text))) return false
      if (!reader.fn || !ts.isIdentifier(id.parent) && ts.isPropertyAccessExpression(id.parent)) return true
      // Another function that happens to have the same name.
      const found = declaration(id)
      return !(found && ts.isFunctionLike(found) && found !== reader.fn)
    }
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
    if (isWrapper(parent) || ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent)) return onlyValue(parent as ts.Expression)
    if (ts.isExportAssignment(parent)) return true
    if (ts.isBinaryExpression(parent)) return parent.left === node // Gate.displayName = '…', or module.exports.useFlag = …
    return (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) && parent.initializer === node
  }

  // The list grows while it runs, because a read can turn out to be a new hook or component.
  for (const reader of readers) {
    const matches = nameTest(reader)
    let used = false
    for (const file of files) {
      const visit = (node: ts.Node) => {
        if (ts.isIdentifier(node) && matches(node)) {
          const callee = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node
          const { parent } = callee
          const uses = !onlyNames(node)
          used ||= uses
          if (ts.isCallExpression(parent) && parent.expression === callee) readCall(parent, reader)
          else if ((ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent)) && parent.tagName === callee) {
            if (reader.prop) readElement(parent, reader)
          } else if (uses) unknown(node)
        }
        ts.forEachChild(node, visit)
      }
      visit(file)
    }
    // lazy(() => import('./Gate')) gives the component a name that can't be followed.
    if (reader.fn) for (const { node, stem: name } of lazyImports) if (name === stem(reader.fn.getSourceFile().fileName)) unknown(node)
    // Something uses it in a way that can't be seen here, or it is dead code.
    if (!used && reader.from) unknown(reader.from)
  }

  return { reads, resolve: (node: ts.Expression) => namesOf(node) }
}
