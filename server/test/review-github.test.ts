import { describe, expect, test } from 'vitest'
import { get, git, post, runFlag } from './helpers.ts'
import { token, waitingRun } from './review-helpers.ts'

describe('approving with a GitHub token', () => {
  test('pushes one branch and opens one pull request, however often it is approved', async () => {
    const { app, store, target, github, run, approve } = await waitingRun({ github: true })

    expect(await get(app, '/api/settings')).toMatchObject({ canOpenPullRequests: true })

    const [first, second] = await Promise.all([approve(), approve()])
    const third = await approve()

    for (const { status, body } of [first, second, third]) {
      expect(status).toBe(200)
      expect(body).toMatchObject({ state: 'approved', prUrl: 'https://github.com/acme/shop/pull/1', branch: 'flagsweep/remove-new-table' })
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
    const problems = [
      // GitHub is asked before the code check starts, so these two answer at once.
      { method: 'GET', status: 401, message: /didn’t accept the token/ },
      { method: 'GET', status: 403, message: /can’t open pull requests/ },
      // The branch is already pushed when this one fails.
      { method: 'POST', status: 500, message: /answered with an error \(500\)/ },
    ]
    for (const { message, ...fail } of problems) {
      github.state.fail = fail
      const failed = await approve()
      expect(failed.status).toBe(502)
      expect(failed.body.error).toMatch(message)
      expect(failed.body.error).not.toContain(token)
      expect(store.run(run.id)!.state).toBe('review')
    }

    github.state.fail = null
    const { body } = await approve()

    expect(body).toMatchObject({ state: 'approved', branch: 'flagsweep/remove-new-table' })
    expect(git(github.bare, 'branch', '--list', 'flagsweep/*').trim().split('\n')).toHaveLength(1)
  })

  test('opens no second pull request for a flag while the first one is open', async () => {
    const { app, github, approve } = await waitingRun({ github: true })
    await approve()
    const { run: second } = await runFlag(app, 'new-table')

    const early = await post(app, `/api/runs/${second.id}/approve`)
    expect(early.statusCode).toBe(409)
    expect(early.json().error).toContain('already an open pull request that removes this flag: https://github.com/acme/shop/pull/1')

    github.pulls[0]!.state = 'closed'
    const later = await post(app, `/api/runs/${second.id}/approve`)
    expect(later.json()).toMatchObject({ state: 'approved', prUrl: 'https://github.com/acme/shop/pull/2' })
  })
})
