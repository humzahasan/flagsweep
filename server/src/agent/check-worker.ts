// Runs in its own process, so a slow check can be stopped and never blocks the server.
// Node runs this file directly, so it can only use TypeScript syntax that Node can strip.
import { existsSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import ts from 'typescript'
import { projectSettings } from '../project.ts'

const [target, ...source] = process.argv.slice(2) as [string, ...string[]]
const folders = source.map((folder) => resolve(target, folder) + '/')
const inSource = (file: string) => !file.includes('/node_modules/') && folders.some((folder) => file.startsWith(folder))

/** For an app without settings of its own. */
const plain: ts.CompilerOptions = {
  jsx: ts.JsxEmit.ReactJSX,
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  resolveJsonModule: true,
  allowImportingTsExtensions: true,
  strict: false,
}

const project = projectSettings(target, inSource) ?? { options: plain, files: [] }
const code = folders.filter((folder) => existsSync(folder)).flatMap((folder) =>
  ts.sys.readDirectory(folder, ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts'], ['**/node_modules']),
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
    // Lines move when code is removed, so the key that finds new errors leaves them out. It leaves out the contents of
    // types too: an old error can list every flag in the flag file, and that text changes when a flag goes.
    const key = `${path} ${d.code} ${message.replace(/'[^']*\{[^']*'/g, "'{}'")}`
    errors.push({ key, text: `${path}:${line}: ${message}` })
  }
}
process.stdout.write(JSON.stringify(errors))
