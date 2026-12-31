import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const worker = fileURLToPath(new URL('./check-worker.ts', import.meta.url))

export type CodeError = { key: string; text: string }

/** Every problem the TypeScript compiler finds in the app's source, in TypeScript and JavaScript. */
export async function checkCode(target: string, source: string[], signal?: AbortSignal): Promise<CodeError[]> {
  const { stdout } = await run(process.execPath, ['--no-warnings', worker, target, ...source], {
    signal,
    maxBuffer: 512 * 1024 * 1024,
  })
  return JSON.parse(stdout) as CodeError[]
}

/** The errors that weren't there before. A repo's old errors are not this change's fault. */
export function newErrors(before: CodeError[], after: CodeError[]): string[] {
  const known = new Map<string, number>()
  for (const { key } of before) known.set(key, (known.get(key) ?? 0) + 1)
  return after.filter(({ key }) => {
    const left = known.get(key) ?? 0
    known.set(key, left - 1)
    return left <= 0
  }).map((e) => e.text)
}
