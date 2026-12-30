import { expect, test } from 'vitest'
import type { FlagsView } from '../src/types.ts'
import { daysAgo, get, start } from './helpers.ts'

/** The reason shown for one flag, with the code and the entry as given. */
async function reasonFor(entry: object, code: string): Promise<string> {
  const { app } = start({ files: { 'flags.json': JSON.stringify({ flags: [{ key: 'one', rollout: 100, ...entry }] }), 'src/App.js': code } })
  return (await get<FlagsView>(app, '/api/flags')).flags[0]!.reason
}

test('the reasons read as whole sentences', async () => {
  expect(await reasonFor({ createdAt: daysAgo(200) }, '')).toBe('The code never mentions it, and it was added 200 days ago.')
  expect(await reasonFor({}, '// one')).toBe('On for everyone, but nothing shows since when. The name only appears as text in the code.')
  expect(await reasonFor({ updatedAt: daysAgo(200) }, '// one')).toBe('On for everyone for 200 days. The name only appears as text in the code.')
})

test('a broken flag file names the line, not the parser’s own code', async () => {
  const { app } = start({ files: { 'flags.json': '{\n  "flags": [{ "key" "one" }]\n}', 'src/App.js': '' } })
  expect(await get(app, '/api/flags')).toEqual({ error: 'The flag file is not valid JSON. Line 2 has a mistake. Fix it and try again.' })
})
