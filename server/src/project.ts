// The code check runs this in plain Node, so it can only use TypeScript syntax that Node can strip.
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import ts from 'typescript'

function parse(path: string): ts.ParsedCommandLine {
  const { config } = ts.readConfigFile(path, ts.sys.readFile)
  return ts.parseJsonConfigFileContent(config ?? {}, ts.sys, dirname(path), undefined, path)
}

/** The app's own TypeScript settings, or null without any. A config that only points at other configs is followed one level. */
export function projectSettings(target: string, inSource: (file: string) => boolean): { options: ts.CompilerOptions; files: string[] } | null {
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const path = join(target, name)
    if (!existsSync(path)) continue
    const own = parse(path)
    const linked = (own.projectReferences ?? []).map((r) => ts.resolveProjectReferencePath(r)).filter(existsSync).map(parse)
    const match = [own, ...linked].find((config) => config.fileNames.some(inSource)) ?? own
    return { options: match.options, files: match.fileNames }
  }
  return null
}
