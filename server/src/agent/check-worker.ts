// Runs in its own process, so a slow check can be stopped and never blocks the server.
// Node runs this file directly, so it can only use TypeScript syntax that Node can strip.
import { existsSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import ts from 'typescript'

const [target, ...source] = process.argv.slice(2) as [string, ...string[]]
const folders = source.map((folder) => resolve(target, folder) + '/')
const inSource = (file: string) => folders.some((folder) => file.startsWith(folder))

function parse(path: string): ts.ParsedCommandLine {
  const { config } = ts.readConfigFile(path, ts.sys.readFile)
  return ts.parseJsonConfigFileContent(config ?? {}, ts.sys, dirname(path), undefined, path)
}

/** The project's own settings. A config that only points at other configs is followed one level. */
function projectOptions(): { options: ts.CompilerOptions; files: string[] } {
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const path = join(target, name)
    if (!existsSync(path)) continue
    const own = parse(path)
    const linked = (own.projectReferences ?? []).map((r) => ts.resolveProjectReferencePath(r)).filter(existsSync).map(parse)
    const match = [own, ...linked].find((config) => config.fileNames.some(inSource)) ?? own
    return { options: match.options, files: match.fileNames }
  }
  return {
    options: {
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      resolveJsonModule: true,
      allowImportingTsExtensions: true,
      strict: false,
    },
    files: [],
  }
}

const project = projectOptions()
const code = folders.filter((folder) => existsSync(folder)).flatMap((folder) =>
  ts.sys.readDirectory(folder, ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs'], ['**/node_modules']),
)
const program = ts.createProgram([...new Set([...project.files, ...code])], {
  ...project.options,
  // JavaScript has no types to check, but this still finds names, imports and props that are gone.
  allowJs: true,
  checkJs: true,
  noUnusedLocals: true,
  noEmit: true,
  skipLibCheck: true,
  composite: false,
  incremental: false,
  tsBuildInfoFile: undefined,
})

const errors: { key: string; text: string }[] = []
for (const file of program.getSourceFiles()) {
  if (!inSource(file.fileName)) continue
  for (const d of [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]) {
    const path = relative(target, file.fileName)
    const message = ts.flattenDiagnosticMessageText(d.messageText, ' ')
    const line = file.getLineAndCharacterOfPosition(d.start ?? 0).line + 1
    // Lines move when code is removed, so the key that finds new errors leaves them out.
    errors.push({ key: `${path} ${d.code} ${message}`, text: `${path}:${line}: ${message}` })
  }
}
process.stdout.write(JSON.stringify(errors))
