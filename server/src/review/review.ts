import { realpathSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { checkCode, newErrors } from '../agent/check.ts'
import { mayRemove, rightBranch } from '../agent/policy.ts'
import { readsOf } from '../agent/tools.ts'
import { linkPackages } from '../agent/workspace.ts'
import type { Deps } from '../app.ts'
import { UserError } from '../errors.ts'
import type { Config } from '../config.ts'
import { listFlags, otherFiles } from '../flags/index.ts'
import { git, repoRoot } from '../git.ts'
import type { Run } from '../types.ts'
import { checkAccess, githubRepo, isOpen, openPullRequest, signIn, type GitHub } from './github.ts'

/** The repo changed since the run, so its diff no longer fits. A person has to look again. */
class Outdated extends Error {}

/** Where the approved change goes: the newest base commit, and GitHub when there is a token for it. */
type Destination = { repo: string; base: string; github: GitHub | null }

// The repo's own hooks could stop a commit or change it after the check. Its pull request still runs its checks.
const quiet = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false']

export class Reviewer {
  /** Approvals in progress, so a double click waits for the first one. */
  private readonly approving = new Map<string, Promise<Run>>()

  constructor(private readonly deps: Deps) {}

  reject(id: string, reason: string): Run {
    const why = reason.trim()
    if (!why) throw new UserError('Say why you reject this diff.')
    if (this.approving.has(id)) throw new UserError('This diff is being approved right now.', 409)
    this.inReview(id)
    return this.deps.store.move(id, ['review'], 'rejected', { rejectReason: why })!
  }

  approve(id: string): Promise<Run> {
    const current = this.approving.get(id)
    if (current) return current
    const work = this.apply(id).finally(() => this.approving.delete(id))
    this.approving.set(id, work)
    return work
  }

  /** True with a token and a target whose origin is on GitHub. */
  async canOpenPullRequests(): Promise<boolean> {
    const repo = await repoRoot(this.deps.config.target)
    return Boolean(repo && (await this.github(repo)))
  }

  private async github(repo: string): Promise<GitHub | null> {
    const { githubToken: token, githubApi } = this.deps
    const name = githubRepo(await git(repo, ['remote', 'get-url', 'origin']).catch(() => ''))
    return token && name ? { repo: name, token, api: githubApi ?? 'https://api.github.com' } : null
  }

  private inReview(id: string): Run {
    const run = this.deps.store.run(id)
    if (!run) throw new UserError('This run doesn’t exist any more. Pick another one on the Runs page.', 404)
    // Its diff belongs to the frozen copy of the sample app, not to the target.
    if (run.kind === 'eval') throw new UserError('An eval run is only scored, so there is nothing to review.', 409)
    if (run.state !== 'review') throw new UserError('This run isn’t waiting for a review.', 409)
    return run
  }

  private async apply(id: string): Promise<Run> {
    const { store } = this.deps
    if (store.run(id)?.state === 'approved') return store.run(id)!
    const run = this.inReview(id)
    const to = await this.destination()
    await this.noEarlierRemoval(run, to)
    const folder = realpathSync(await mkdtemp(join(tmpdir(), 'flagsweep-review-')))
    const copy = join(folder, 'repo')
    try {
      await git(to.repo, [...quiet, 'worktree', 'add', '-q', '--detach', copy, to.base])
      await this.changeAndCheck(run, to, copy)

      const branch = run.branch ?? (await this.freeName(to, run))
      const title = titleOf(run)
      await this.commit(copy, title, run.reason ?? '')
      const commit = (await git(copy, ['rev-parse', 'HEAD'])).trim()
      await git(to.repo, ['branch', '-f', branch, commit]).catch(() => {
        throw new UserError(`The branch “${branch}” is checked out. Switch to another branch, then approve again.`, 409)
      })
      // Saved before the push, so a second try after a failure uses the same branch.
      store.updateRun(id, { branch })

      let prUrl: string | null = null
      if (to.github) {
        const { github } = to
        await git(to.repo, ['push', '-q', ...(run.branch ? ['--force'] : []), address(github), `refs/heads/${branch}`], signIn(github.token))
          .catch(() => { throw new UserError('The branch couldn’t be pushed to GitHub. Check that the token may write to this repo, then approve again.', 502) })
        prUrl = await openPullRequest(github, { branch, base: this.deps.config.baseBranch, title, body: bodyOf(run) })
      }
      return store.move(id, ['review'], 'approved', { prUrl })!
    } catch (error) {
      if (!(error instanceof Outdated)) throw error
      return store.move(id, ['review'], 'handed', { decision: 'hand_over', stopped: true, reason: `${error.message} Nothing was changed in the repo.` })!
    } finally {
      await git(to.repo, ['worktree', 'remove', '--force', copy]).catch(() => {})
      await rm(folder, { recursive: true, force: true })
    }
  }

  /** One flag gets one pull request, so an earlier one has to be merged or closed first. */
  private async noEarlierRemoval(run: Run, { repo, github }: Destination): Promise<void> {
    const same = (r: Run) => r.id !== run.id && r.kind === run.kind && (r.kind === 'unused' || r.flag === run.flag)
    const earlier = this.deps.store.runs({ state: 'approved' }).find(same)
    if (!earlier) return
    const what = run.kind === 'unused' ? 'unused entries' : 'this flag'
    if (github && earlier.prUrl) {
      if (await isOpen(github, earlier.prUrl)) throw new UserError(`There is already an open pull request that removes ${what}: ${earlier.prUrl}. Merge or close it, then approve again.`, 409)
    } else if ((await git(repo, ['branch', '--list', earlier.branch!])).trim()) {
      throw new UserError(`The branch “${earlier.branch}” already removes ${what}. Merge or delete it, then approve again.`, 409)
    }
  }

  private async destination(): Promise<Destination> {
    const { config } = this.deps
    const repo = await repoRoot(config.target)
    if (!repo) throw new UserError('The target isn’t in a git repo, so there is nowhere to put a branch.', 409)
    const branch = config.baseBranch
    const github = await this.github(repo)
    if (github) {
      await checkAccess(github)
      await git(repo, ['fetch', '-q', address(github), `+refs/heads/${branch}:refs/remotes/origin/${branch}`], signIn(github.token)).catch(() => {
        throw new UserError(`The newest “${branch}” couldn’t be fetched from GitHub. Check the token and “baseBranch”, then approve again.`, 502)
      })
    }
    // Without a token there is no fetch, so the local branch is the best we know.
    const refs = [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]
    for (const ref of github ? refs.toReversed() : refs) {
      const base = await git(repo, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]).then((s) => s.trim(), () => null)
      if (base) return { repo, base, github }
    }
    throw new UserError(`There is no branch called “${branch}”. Fix “baseBranch” in flagsweep.config.json.`, 409)
  }

  /** Puts the diff on the newest code, and makes sure that everything that was true for the run still is. */
  private async changeAndCheck(run: Run, to: Destination, copy: string): Promise<void> {
    const { config } = this.deps
    const app = relative(realpathSync(to.repo), realpathSync(config.target))
    const latest: Config = { ...config, target: join(copy, app) }
    const base = config.baseBranch
    const now = this.deps.now?.() ?? new Date()

    const list = await listFlags(latest, now).catch(() => { throw new Outdated(`The flags can’t be read on “${base}”.`) })
    if (run.kind === 'agent') {
      const flag = list.flags.find((f) => f.name === run.flag)
      if (!flag) throw new Outdated(`The flag is already gone from “${base}”.`)
      if (mayRemove(flag, config.staleDays) ?? rightBranch(flag, run.decision!)) throw new Outdated(`The flag changed on “${base}” since this run.`)
    }
    await linkPackages(realpathSync(to.repo), realpathSync(config.target), copy)
    const before = await checkCode(latest.target, config.source)

    await git(copy, ['apply', '--3way', '--index', '--whitespace=nowarn', '-'], {}, run.diff!).catch(() => {
      throw new Outdated(`This diff doesn’t fit on “${base}”. Either “${base}” changed in the same lines since this run, or the run read changes that aren’t on “${base}” yet.`)
    })
    const lists = otherFiles(latest).find((f) => f.records.some((r) => run.kind === 'agent' && r.name === run.flag))
    if (lists) throw new Outdated(`${lists.path} on “${base}” lists this flag too, and the run didn’t remove it from there.`)
    if (run.kind === 'agent' && readsOf(run.flag, latest).length) throw new Outdated(`“${base}” has code that still uses this flag, which wasn’t there during this run.`)
    if (run.kind === 'unused') {
      const left = new Set((await listFlags(latest, now)).flags.filter((f) => f.inFile).map((f) => f.name))
      const inUse = list.flags.filter((f) => f.inFile && !left.has(f.name) && !list.removableUnused.includes(f.name))
      if (inUse.length) throw new Outdated(`On “${base}”, ${inUse.map((f) => f.name).join(', ')} can’t be removed any more.`)
    }
    if (newErrors(before, await checkCode(latest.target, config.source)).length) {
      throw new Outdated(`The code check fails with this change on the newest “${base}”.`)
    }
  }

  private async commit(copy: string, title: string, reason: string): Promise<void> {
    const known = await git(copy, ['config', 'user.email']).then((s) => Boolean(s.trim()), () => false)
    const who = known ? [] : ['-c', 'user.name=FlagSweep', '-c', 'user.email=flagsweep@localhost']
    await git(copy, [...quiet, ...who, 'commit', '-q', '-m', title, '-m', reason])
  }

  /** A readable branch name. An older branch with that name may hold someone's work, so it is left alone. */
  private async freeName({ repo, github }: Destination, run: Run): Promise<string> {
    const slug = run.kind === 'unused' ? 'unused-flags' : run.flag.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || run.id
    const name = `flagsweep/remove-${slug}`
    const local = await git(repo, ['branch', '--list', name])
    const pushed = github ? await git(repo, ['ls-remote', '--heads', address(github), `refs/heads/${name}`], signIn(github.token)).catch(() => '') : ''
    return local.trim() || pushed.trim() ? `${name}-${run.id}` : name
  }
}

const address = ({ repo }: GitHub) => `https://github.com/${repo}.git`

const titleOf = (run: Run) => (run.kind === 'unused' ? `Remove ${run.flag} from the flag file` : `Remove the ${run.flag} flag`)

function bodyOf(run: Run): string {
  const facts = run.kind === 'unused' ? [] : [
    `- Kept: the "${run.decision === 'keep_on' ? 'on' : 'off'}" code, because the flag is ${run.rollout === 100 ? 'on' : 'off'} for everyone`,
    `- Last changed: ${run.age?.source === 'at-least' ? 'at least ' : ''}${run.age?.days} days ago${run.age?.source === 'estimated' ? ' (estimated from the date it was added)' : ''}`,
  ]
  const check = run.check?.language === 'javascript'
    ? '- Code check: passed. This is a lighter check, because JavaScript has no types'
    : '- Code check: passed'
  return `${run.reason}\n\n${[...facts, check].join('\n')}\n\nPrepared by FlagSweep (run ${run.id}) and approved by a person in its console.`
}
