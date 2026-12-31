import { describe, expect, test } from 'vitest'
import type { Run } from '../src/types.ts'
import { finish, get, git, post, runFlag, start } from './helpers.ts'
import { waitingRun } from './review-helpers.ts'

describe('approving without a GitHub token', () => {
  test('puts the change on a new local branch and leaves everything else alone', async () => {
    const { app, target, approve } = await waitingRun()
    const main = git(target, 'rev-parse', 'main')
    expect(await get(app, '/api/settings')).toMatchObject({ canOpenPullRequests: false })

    const { status, body } = await approve()

    expect(status).toBe(200)
    expect(body).toMatchObject({ state: 'approved', branch: 'flagsweep/remove-new-table', prUrl: null })
    expect(git(target, 'show', `${body.branch}:src/App.jsx`)).not.toContain('new-table')
    expect(git(target, 'show', `${body.branch}:flags.json`)).not.toContain('new-table')
    expect(git(target, 'log', '-1', '--format=%s', body.branch!).trim()).toBe('Remove the new-table flag')
    expect(git(target, 'rev-parse', 'main')).toBe(main)
    expect(git(target, 'status', '--porcelain')).toBe('')
    expect(git(target, 'branch', '--show-current').trim()).toBe('main')
    expect(git(target, 'worktree', 'list').trim().split('\n')).toHaveLength(1)
  })

  test('leaves an older branch with the same name alone', async () => {
    const { target, run, approve } = await waitingRun()
    git(target, 'branch', 'flagsweep/remove-new-table')
    const older = git(target, 'rev-parse', 'flagsweep/remove-new-table')

    const { body } = await approve()

    expect(body.branch).toBe(`flagsweep/remove-new-table-${run.id}`)
    expect(git(target, 'rev-parse', 'flagsweep/remove-new-table')).toBe(older)
  })

  test('makes no second branch for a flag while the first one is there', async () => {
    const { app, target, approve } = await waitingRun()
    const { body: first } = await approve()
    const { run: second } = await runFlag(app, 'new-table')

    const early = await post(app, `/api/runs/${second.id}/approve`)
    expect(early.statusCode).toBe(409)
    expect(early.json().error).toBe('The branch “flagsweep/remove-new-table” already removes this flag. Merge or delete it, then approve again.')

    git(target, 'branch', '-D', first.branch!)
    expect((await post(app, `/api/runs/${second.id}/approve`)).json()).toMatchObject({ state: 'approved', branch: 'flagsweep/remove-new-table' })
  })

  test('explains itself when the target has no git repo, and keeps the run open', async () => {
    const { app } = start()
    const { run } = await runFlag(app, 'new-table')

    const response = await post(app, `/api/runs/${run.id}/approve`)

    expect(response.statusCode).toBe(409)
    expect(response.json().error).toMatch(/isn’t in a git repo/)
    expect((await get<{ run: Run }>(app, `/api/runs/${run.id}`)).run.state).toBe('review')
  })
})

describe('rejecting', () => {
  test('saves the reason and ends the run', async () => {
    const { app, target, run, approve } = await waitingRun()

    const response = await post(app, `/api/runs/${run.id}/reject`, { reason: '  Sales still demos the old table.  ' })

    expect(response.json()).toMatchObject({ state: 'rejected', rejectReason: 'Sales still demos the old table.', reason: run.reason })
    expect((await approve()).status).toBe(409)
    expect(git(target, 'branch', '--list', 'flagsweep/*')).toBe('')
  })

  test('needs a reason', async () => {
    const { app, run } = await waitingRun()
    for (const body of [{}, { reason: '   ' }]) {
      const response = await post(app, `/api/runs/${run.id}/reject`, body)
      expect(response.statusCode).toBe(400)
      expect(response.json().error).toBe('Say why you reject this diff.')
    }
    expect((await get<{ run: Run }>(app, `/api/runs/${run.id}`)).run.state).toBe('review')
  })
})

describe('runs that have nothing to review', () => {
  test('a run that left its flag, an eval run and an unknown run', async () => {
    const { app, store } = start({ script: [finish('leave')] })
    const { run } = await runFlag(app, 'half-on')
    const scored = store.createRun({ flag: 'new-table', kind: 'eval' })
    store.move(scored.id, ['queued'], 'review')

    for (const action of ['approve', 'reject']) {
      expect((await post(app, `/api/runs/${run.id}/${action}`, { reason: 'No.' })).statusCode).toBe(409)
      expect((await post(app, `/api/runs/${scored.id}/${action}`, { reason: 'No.' })).json().error).toMatch(/only scored/)
      expect((await post(app, `/api/runs/nope/${action}`, { reason: 'No.' })).statusCode).toBe(404)
    }
  })
})
