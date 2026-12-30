import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import type { Run } from '../src/types.ts'
import { git, goodRun, post, runFlag, smallApp, start, writeApp } from './helpers.ts'

export const token = 'test-token-that-must-not-leak'

type Request = { method: string; path: string; body: Record<string, string> | null; authorization: string | undefined }

/** Stands in for GitHub: a bare repo to push to, and an API that opens pull requests. */
export async function fakeGitHub(target: string) {
  const bare = mkdtempSync(join(tmpdir(), 'flagsweep-remote-'))
  git(bare, 'init', '-q', '--bare', '-b', 'main')
  git(target, 'remote', 'add', 'origin', 'https://github.com/acme/shop')
  // git goes to the bare repo when FlagSweep pushes to the real address.
  git(target, 'config', `url.${bare}.insteadOf`, 'https://github.com/acme/shop.git')
  git(target, 'push', '-q', bare, 'main')

  const requests: Request[] = []
  const pulls: { head: string; html_url: string; state: string }[] = []
  const state = { fail: null as { method: string; status: number } | null }
  const server = createServer(async (request, response) => {
    const text = await read(request)
    const { pathname, searchParams } = new URL(request.url!, 'http://localhost')
    const body = text ? JSON.parse(text) : null
    requests.push({ method: request.method!, path: pathname, body, authorization: request.headers.authorization })
    const answer = (status: number, data: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data))
    const { fail } = state
    if (fail && fail.method === request.method) return answer(fail.status, { message: `Bad request with ${token}` })
    if (pathname === '/repos/acme/shop') return answer(200, { full_name: 'acme/shop' })
    const one = /\/pulls\/(\d+)$/.exec(pathname)
    if (one) return answer(200, pulls[Number(one[1]) - 1])
    if (request.method === 'GET') return answer(200, pulls.filter((p) => `acme:${p.head}` === searchParams.get('head')))
    pulls.push({ head: body.head, html_url: `https://github.com/acme/shop/pull/${pulls.length + 1}`, state: 'open' })
    return answer(201, pulls.at(-1))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  onTestFinished(() => {
    server.close()
    server.closeAllConnections()
    rmSync(bare, { recursive: true, force: true })
  })
  return { bare, requests, pulls, state, api: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

const read = async (request: IncomingMessage) => {
  let text = ''
  for await (const chunk of request) text += chunk
  return text
}

/** An app in git with a finished run for new-table that waits for a review. */
export async function waitingRun(options: { github?: boolean } = {}) {
  const target = writeApp(smallApp, { git: true })
  const github = options.github ? await fakeGitHub(target) : null
  // Enough replies for a second run of the same flag.
  const { app, store } = start({ target, script: [...goodRun, ...goodRun], ...(github ? { githubToken: token, githubApi: github.api } : {}) })
  const { run } = await runFlag(app, 'new-table')
  if (run.state !== 'review') throw new Error(`The run ended as ${run.state}: ${run.reason}`)
  const approve = async () => {
    const response = await post(app, `/api/runs/${run.id}/approve`)
    return { status: response.statusCode, body: response.json<Run & { error?: string }>() }
  }
  return { app, store, target, github: github!, run, approve }
}

/** Commits a change to the target's main branch, as if a colleague merged something. */
export function commitChange(target: string, path: string, text: string) {
  writeFileSync(join(target, path), text)
  git(target, 'add', '-A')
  git(target, 'commit', '-q', '-m', `Change ${path}`)
}
