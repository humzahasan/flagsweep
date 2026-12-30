import { expect, test } from 'vitest'
import { git, smallApp } from './helpers.ts'
import { commitChange, waitingRun } from './review-helpers.ts'

const appWith = (from: string, to: string) => smallApp['src/App.jsx'].replace(from, to)

test.each([
  ['the same lines changed', 'src/App.jsx', appWith('return <NewTable rows={rows} />', 'return <NewTable rows={rows} wide />'), /same lines/],
  ['new code uses the flag', 'src/Extra.jsx', "import { useFlag } from './useFlag.js'\nexport const useExtra = () => useFlag('new-table')\n", /“main” has code that still uses this flag/],
  ['the flag was turned down', 'flags.json', smallApp['flags.json'].replace('"rollout": 100', '"rollout": 50'), /The flag changed on “main”/],
  ['the change breaks newer code', 'src/Extra.jsx', "import { OldTable } from './OldTable.jsx'\nexport const Extra = () => <OldTable rows={[]} />\n", /code check fails/],
])('hands over when %s', async (_name, path, text, reason) => {
  const { target, approve } = await waitingRun()
  commitChange(target, path, text)

  const { status, body } = await approve()

  expect(status).toBe(200)
  expect(body).toMatchObject({ state: 'handed', decision: 'hand_over' })
  expect(body.reason).toMatch(reason)
  expect(git(target, 'branch', '--list', 'flagsweep/*')).toBe('')
  expect(git(target, 'status', '--porcelain')).toBe('')
})
