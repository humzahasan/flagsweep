import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, onTestFinished, test } from 'vitest'
import { loadConfig } from '../src/config.ts'
import type { FlagsView } from '../src/types.ts'
import { finish, get, runFlag, smallApp, start, writeApp } from './helpers.ts'

function load(settings: object, files: Record<string, string> = smallApp) {
  const target = writeApp(files)
  const folder = mkdtempSync(join(tmpdir(), 'flagsweep-config-'))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  const path = join(folder, 'flagsweep.config.json')
  writeFileSync(path, JSON.stringify({ target, fields: { name: 'key', rollout: 'rollout', addedAt: 'createdAt', changedAt: 'updatedAt', permanent: 'permanent' }, ...settings }))
  return loadConfig(path, {})
}

describe('paths in the config can be written in any usual way', () => {
  test.each([
    { source: ['./src'], flagFile: './flags.json' },
    { source: ['src/'], flagFile: 'flags.json' },
    { source: ['.'], flagFile: './/flags.json' },
  ])('$source and $flagFile', async (settings) => {
    const config = load(settings)
    const { app } = start({ target: config.target, config })
    const flag = (await get<FlagsView>(app, '/api/flags')).flags.find((f) => f.name === 'new-table')
    expect(flag?.usage.sites[0]).toMatchObject({ file: 'src/App.jsx', how: 'call' })
    const { run } = await runFlag(app, 'new-table')
    expect(run).toMatchObject({ state: 'review', decision: 'keep_on' })
  })

  test('the other flag files too, and one path needs no list', () => {
    expect(load({ otherFlagFiles: ['./config/*.json'] }).otherFlagFiles).toEqual(['config/*.json'])
    expect(load({ otherFlagFiles: './config/*.json' as unknown as string[] }).otherFlagFiles).toEqual(['config/*.json'])
  })

  test('the flag file stays closed to the agent when it is inside the source', async () => {
    const { 'flags.json': flags, ...rest } = smallApp
    const config = load({ source: ['./src/'], flagFile: './src/flags.json' }, { ...rest, 'src/flags.json': flags! })
    const edit = { call: 'propose_change', input: { edits: [{ path: 'src/flags.json', find: 'new-table', replace: 'x' }] } }
    const { events } = await runFlag(start({ target: config.target, config, script: [edit, finish('hand_over')] }).app, 'new-table')
    expect(events.find((e) => e.kind === 'refusal')).toMatchObject({ output: { rule: 'outside' } })
  })

  test.each([{ source: ['../other'] }, { source: ['/etc'] }, { flagFile: '../flags.json' }, { otherFlagFiles: ['../*.json'] }])('%o leads out of the target, so it is refused', (settings) => {
    expect(() => load(settings)).toThrow('has to be a path inside the target')
  })
})

test('a second server stops before it touches the first one’s runs', async () => {
  const other = createServer()
  const busy = await new Promise<boolean>((done) => other.once('error', () => done(false)).listen(4310, '127.0.0.1', () => done(true)))
  onTestFinished(() => void (busy && other.close()))
  const main = fileURLToPath(new URL('../src/index.ts', import.meta.url))
  const { code, output } = await new Promise<{ code: unknown; output: string }>((done) =>
    execFile(process.execPath, ['--import', 'tsx', main], { timeout: 20_000 }, (error, _, stderr) => done({ code: error?.code, output: stderr })))
  expect(code).toBe(1)
  expect(output).toContain('Port 4310 is in use')
})
