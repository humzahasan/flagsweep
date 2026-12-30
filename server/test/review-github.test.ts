import { describe, expect, test } from 'vitest'
import { get, git } from './helpers.ts'
import { token, waitingRun } from './review-helpers.ts'

describe('approving with a GitHub token', () => {
  test('pushes one branch and opens one pull request, however often it is approved', async () => {
    const { app, store, target, github, run, approve } = await waitingRun({ github: true })

    expect(await get(app, '/api/settings')).toMatchObject({ canOpenPullRequests: true })

    const [first, second] = await Promise.all([approve(), approve()])
    const third = await approve()

    for (const { status, body } of [first, second, third]) {
      expect(status).toBe(200)
      expect(body).toMatchObject({ state: 'pr_open', prUrl: 'https://github.com/acme/shop/pull/1', branch: 'flagsweep/remove-new-table' })
    }
    const opened = github.requests.filter((r) => r.method === 'POST')
    expect(opened).toHaveLength(1)
    expect(opened[0]).toMatchObject({
      path: '/repos/acme/shop/pulls',
      authorization: `Bearer ${token}`,
      body: { head: 'flagsweep/remove-new-table', base: 'main', title: 'Remove the new-table flag' },
    })
    expect(opened[0]!.body!.body).toContain('On for everyone for 200 days.')
    expect(opened[0]!.body!.body).toContain('lighter check, because JavaScript has no types')
    expect(git(github.bare, 'show', 'flagsweep/remove-new-table:src/App.jsx')).not.toContain('new-table')
    expect(git(github.bare, 'rev-parse', 'main')).toBe(git(target, 'rev-parse', 'main'))

    const everything = JSON.stringify([await get(app, `/api/runs/${run.id}`), store.events({})]) + git(target, 'config', '--list')
    expect(everything).not.toContain(token)
  })

  test('keeps the run open when GitHub fails, and a second try uses the same branch', async () => {
    const { github, run, approve, store } = await waitingRun({ github: true })
    const problems: Record<number, RegExp> = {
      500: /didn’t open the pull request/,
      401: /didn’t accept the token/,
      403: /can’t open pull requests/,
    }
    for (const [status, message] of Object.entries(problems)) {
      github.state.fail = Number(status)
      const failed = await approve()
      expect(failed.status).toBe(502)
      expect(failed.body.error).toMatch(message)
      expect(failed.body.error).not.toContain(token)
      expect(store.run(run.id)!.state).toBe('review')
    }

    github.state.fail = null
    const { body } = await approve()

    expect(body).toMatchObject({ state: 'pr_open', branch: 'flagsweep/remove-new-table' })
    expect(git(github.bare, 'branch', '--list', 'flagsweep/*').trim().split('\n')).toHaveLength(1)
  })
})
