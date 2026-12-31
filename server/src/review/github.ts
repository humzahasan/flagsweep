import { UserError } from '../errors.ts'

export type GitHub = {
  /** owner/name */
  repo: string
  token: string
  /** Only tests use another address. */
  api: string
}

/** The repo behind a remote address, or null when it isn't on GitHub. */
export function githubRepo(remote: string): string | null {
  return /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim())?.[1] ?? null
}

/** Settings that let git sign in. In the environment, because other programs can read arguments. */
export function signIn(token: string): NodeJS.ProcessEnv {
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
  }
}

async function call<T>({ api, token }: GitHub, path: string, body?: object): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${api}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'user-agent': 'flagsweep',
        'x-github-api-version': '2022-11-28',
      },
      signal: AbortSignal.timeout(30_000),
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  } catch {
    throw new UserError('GitHub isn’t answering. Try to approve again in a minute.', 502)
  }
  if (response.ok) return (await response.json()) as T
  if (response.status === 401) throw new UserError('GitHub didn’t accept the token. Check GITHUB_TOKEN in .env, then restart the server.', 502)
  if (response.status === 403 || response.status === 404) {
    throw new UserError('The GitHub token can’t open pull requests in this repo. Give it write access to contents and pull requests.', 502)
  }
  throw new UserError(`GitHub answered with an error (${response.status}). Try to approve again in a minute.`, 502)
}

/** Finds a wrong token or a missing repo before any other work starts. */
export async function checkAccess(github: GitHub): Promise<void> {
  await call(github, `/repos/${github.repo}`)
}

type PullRequest = { html_url: string; state: string }

/** False once someone merged or closed it. */
export async function isOpen(github: GitHub, url: string): Promise<boolean> {
  return (await call<PullRequest>(github, `/repos/${github.repo}/pulls/${url.split('/').at(-1)}`)).state === 'open'
}

/** Opens a pull request, or returns the open one that this branch already has. */
export async function openPullRequest(github: GitHub, pr: { branch: string; base: string; title: string; body: string }): Promise<string> {
  const owner = github.repo.split('/')[0]!
  const query = new URLSearchParams({ head: `${owner}:${pr.branch}`, base: pr.base, state: 'open' })
  const [existing] = await call<PullRequest[]>(github, `/repos/${github.repo}/pulls?${query}`)
  if (existing) return existing.html_url
  const made = await call<PullRequest>(github, `/repos/${github.repo}/pulls`, {
    head: pr.branch, base: pr.base, title: pr.title, body: pr.body,
  })
  return made.html_url
}
