import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { inSource, type Config } from '../config.ts'
import { git, headCommit, repoRoot } from '../git.ts'

const skippedFolders = new Set(['node_modules', 'dist', 'build', 'coverage'])
/** Never copied, so the model can't read them even when a repo has them committed. */
const secret = /^\.env|^\.(npmrc|yarnrc|yarnrc\.yml|netrc|pypirc)$|^id_(rsa|dsa|ecdsa|ed25519)|\.(pem|key|p12|pfx|jks|keystore)$|^(credentials?|secrets?|service[-_]?account.*)\.(json|ya?ml|toml|ini)$/i

// The user's own git settings (hooks, signing, line endings) must not change the diff.
const plainGit = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const identity = ['-c', 'user.name=FlagSweep', '-c', 'user.email=flagsweep@localhost', '-c', 'core.autocrlf=false']

/**
 * A temporary copy of the target app. Every tool works here, so nothing the model does can touch
 * the real repo. The copy keeps the app's place inside its repo, so the diff applies at the root.
 */
export class Workspace {
  private constructor(
    private readonly root: string,
    /** The copied app. */
    readonly target: string,
    /** Every file the model may see, relative to the target. */
    private readonly paths: Set<string>,
    readonly baseCommit: string | null,
  ) {}

  static async create(config: Config): Promise<Workspace> {
    const from = realpathSync(config.target)
    const repo = await repoRoot(from)
    const repoPath = repo ? realpathSync(repo) : from
    const root = realpathSync(await mkdtemp(join(tmpdir(), 'flagsweep-')))
    try {
      const target = join(root, relative(repoPath, from))
      const paths = repo ? await trackedFiles(from) : await allFiles(from)
      const copied = new Set<string>()
      for (const path of paths) {
        if (secret.test(basename(path)) || (!inSource(config, path) && path.split('/').some((part) => skippedFolders.has(part)))) continue
        // A link could point outside the app. A tracked file can also be missing from disk.
        if (!lstatSync(join(from, path), { throwIfNoEntry: false })?.isFile()) continue
        await mkdir(dirname(join(target, path)), { recursive: true })
        await copyFile(join(from, path), join(target, path))
        copied.add(path)
      }

      const folders = foldersBetween(repoPath, from)
      for (const folder of folders.slice(0, -1)) {
        const parent = join(root, relative(repoPath, folder))
        await mkdir(parent, { recursive: true })
        for (const name of await readdir(folder)) {
          if (/^tsconfig.*\.json$|^package\.json$/.test(name)) await copyFile(join(folder, name), join(parent, name))
        }
      }
      await git(root, ['init', '-q'], plainGit)
      await git(root, [...identity, 'add', '-A', '-f'], plainGit)
      await git(root, [...identity, 'commit', '-q', '--allow-empty', '--no-verify', '-m', 'Start'], plainGit)

      // Added after the commit, so packages are there for the code check but never in the diff.
      await linkPackages(repoPath, from, root)
      return new Workspace(root, target, copied, await headCommit(from))
    } catch (error) {
      await rm(root, { recursive: true, force: true })
      throw error
    }
  }

  files(): string[] {
    return [...this.paths].sort()
  }

  /** Turns a path from the model into one of our files, or null. Nothing outside the list exists for it. */
  find(path: string): string | null {
    const full = resolve(this.target, isAbsolute(path) ? `.${path}` : path)
    const clean = relative(this.target, full).split(sep).join('/')
    return this.paths.has(clean) ? clean : null
  }

  read(path: string): Promise<string> {
    return readFile(join(this.target, path), 'utf8')
  }

  async write(path: string, text: string): Promise<void> {
    await writeFile(join(this.target, path), text)
    this.paths.add(path)
  }

  async delete(path: string): Promise<void> {
    await rm(join(this.target, path))
    this.paths.delete(path)
  }

  /** Puts these files back as they were at the start, deleted ones too. */
  async undo(paths: Iterable<string>): Promise<void> {
    const files = [...paths]
    await git(this.target, [...identity, 'checkout', '-q', 'HEAD', '--', ...files], plainGit)
    for (const file of files) this.paths.add(file)
  }

  diff(): Promise<string> {
    return git(this.root, [...identity, 'diff', '--no-color', '--no-ext-diff', 'HEAD'], plainGit)
  }

  async dispose(): Promise<void> {
    await rm(this.root, { recursive: true, force: true })
  }
}

/** Makes the installed packages available to a copy of the repo, for the code check. */
export async function linkPackages(repo: string, app: string, copy: string): Promise<void> {
  for (const folder of foldersBetween(repo, app)) {
    const packages = join(folder, 'node_modules')
    const link = join(copy, relative(repo, folder), 'node_modules')
    if (existsSync(packages) && !existsSync(link)) await symlink(packages, link)
  }
}

async function trackedFiles(from: string): Promise<string[]> {
  const out = await git(from, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  return [...new Set(out.split('\0').filter(Boolean))]
}

async function allFiles(from: string): Promise<string[]> {
  const found: string[] = []
  const walk = async (folder: string) => {
    for (const entry of await readdir(join(from, folder), { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      const path = folder ? `${folder}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile()) found.push(path)
    }
  }
  await walk('')
  return found
}

/** Every folder from the repo root down to the app, both included. */
function foldersBetween(root: string, app: string): string[] {
  const folders = [app]
  while (folders[0] !== root) folders.unshift(dirname(folders[0]!))
  return folders
}
