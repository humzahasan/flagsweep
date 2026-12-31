import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** Runs git without a shell. Returns its output unchanged. */
export async function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}, input?: string): Promise<string> {
  const work = run('git', args, {
    cwd,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
  })
  if (input !== undefined) work.child.stdin!.end(input)
  return (await work).stdout
}

/** The commit a repo is on, or null without a repo or a commit. */
export async function headCommit(path: string): Promise<string | null> {
  return git(path, ['rev-parse', '--verify', '-q', 'HEAD']).then((out) => out.trim(), () => null)
}

/** The folder that holds .git, or null when the path isn't in a repo. */
export async function repoRoot(path: string): Promise<string | null> {
  return git(path, ['rev-parse', '--show-toplevel']).then((out) => out.trim(), () => null)
}
