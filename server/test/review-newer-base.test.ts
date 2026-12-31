import { expect, test } from 'vitest'
import { git, smallApp } from './helpers.ts'
import { commitChange, waitingRun } from './review-helpers.ts'

test('a change elsewhere on the base branch is kept, and the diff goes on top of it', async () => {
  const { target, approve } = await waitingRun()
  commitChange(target, 'src/Rest.jsx', smallApp['src/Rest.jsx'].replace('brokenBefore', "','"))

  const { body } = await approve()

  expect(body.state).toBe('approved')
  expect(git(target, 'rev-parse', `${body.branch}^`)).toBe(git(target, 'rev-parse', 'main'))
  expect(git(target, 'show', `${body.branch}:src/Rest.jsx`)).toContain(".join(',')")
})
