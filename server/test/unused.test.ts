import { writeFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { scriptedModel } from '../src/models/scripted.ts'
import type { Run } from '../src/types.ts'
import { daysAgo, get, git, post, settled, start, sweepEnded, writeApp } from './helpers.ts'

const old = daysAgo(200)
/** Mixed formatting on purpose, because a cleanup must not touch it. */
const flagFile = (dead: string) => `{
    "flags": [
        { "key": "used", "rollout": 30,   "updatedAt": "${old}" },${dead}
        { "key": "dead-new", "rollout": 0, "updatedAt": "${daysAgo(10)}" },
        { "key": "dead-switch", "rollout": 100, "updatedAt": "${old}", "permanent": true },
        {
          "key": "dead-undated",   "rollout": 100
        }
    ]
}
`
const dead = `
        { "key": "dead-one", "rollout": 100, "updatedAt": "${old}" },
        {   "key": "dead-two",
            "rollout": 0, "createdAt": "${old}" },`
const files = {
  'flags.json': flagFile(dead),
  'src/useFlag.js': 'export const useFlag = (name) => Boolean(name)\n',
  'src/App.jsx': "import { useFlag } from './useFlag.js'\nexport const App = () => (useFlag('used') ? <p>New</p> : null)\n",
}

test('one diff removes the old unused entries, with no model and no other change', async () => {
  const target = writeApp(files, { git: true })
  const { app } = start({ target, model: null })

  const created = await post(app, '/api/runs/unused')
  expect(created.statusCode).toBe(201)
  const { run } = await settled(app, created.json<Run>().id)

  expect(run).toMatchObject({ kind: 'unused', flag: '2 unused entries', state: 'review', decision: 'remove_unused', model: null, cost: 0, check: { ok: true } })
  expect(run.reason).toMatch(/If another app reads this flag file too/)
  expect((await post(app, '/api/runs/unused')).json().error).toMatch(/already a diff/)

  const approved = (await post(app, `/api/runs/${run.id}/approve`)).json<Run>()
  expect(approved).toMatchObject({ state: 'approved', branch: 'flagsweep/remove-unused-flags' })
  expect(git(target, 'show', `${approved.branch}:flags.json`)).toBe(flagFile(''))
  expect(git(target, 'diff', '--name-only', 'main', approved.branch!).trim()).toBe('flags.json')
})

test('an entry that came into use since then stops the approval', async () => {
  const target = writeApp(files, { git: true })
  const { app } = start({ target, model: null })
  const { run } = await settled(app, (await post(app, '/api/runs/unused')).json<Run>().id)
  writeFileSync(`${target}/src/New.jsx`, "import { useFlag } from './useFlag.js'\nexport const New = () => useFlag('dead-two')\n")
  git(target, 'add', '-A')
  git(target, 'commit', '-q', '-m', 'Use dead-two')

  const body = (await post(app, `/api/runs/${run.id}/approve`)).json<Run>()

  expect(body).toMatchObject({ state: 'handed', reason: 'On “main”, dead-two can’t be removed any more. Nothing was changed in the repo.' })
})

test('a sweep prepares the diff once, and not again after a person answered it', async () => {
  const { app } = start({ files, git: true, model: scriptedModel([]) })
  await post(app, '/api/sweep')
  expect(await sweepEnded(app)).toMatchObject({ state: 'done', cost: 0, counts: { review: 1 } })

  const [run] = await get<Run[]>(app, '/api/runs')
  await post(app, `/api/runs/${run!.id}/reject`, { reason: 'The mobile app reads these.' })
  expect((await post(app, '/api/sweep')).json().error).toBe('No flag needs a run right now.')
})
