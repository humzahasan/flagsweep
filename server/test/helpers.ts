import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { onTestFinished } from 'vitest'
import { createApp, type Deps } from '../src/app.ts'
import type { Config } from '../src/config.ts'
import { scriptedModel, type Script, type ScriptStep } from '../src/models/scripted.ts'
import { Store } from '../src/store.ts'
import type { Decision, Run, RunDetail, RunState, SweepStatus } from '../src/types.ts'

export const today = new Date('2026-06-01T12:00:00Z')
export const daysAgo = (days: number) => new Date(today.getTime() - days * 86_400_000).toISOString().slice(0, 10)

/** A small JavaScript app with one flag for each situation. */
export const smallApp = {
  'flags.json': JSON.stringify(
    {
      flags: [
        { key: 'new-table', rollout: 100, updatedAt: daysAgo(200) },
        { key: 'old-banner', rollout: 0, updatedAt: daysAgo(120) },
        { key: 'half-on', rollout: 30, updatedAt: daysAgo(300) },
        { key: 'fresh', rollout: 100, updatedAt: daysAgo(10) },
        { key: 'panic', rollout: 100, updatedAt: daysAgo(400), permanent: true },
        { key: 'undated', rollout: 100 },
        { key: 'export-csv', rollout: 100, updatedAt: daysAgo(200) },
      ],
    },
    null,
    2,
  ),
  'src/useFlag.js': `import file from '../flags.json'\nexport const useFlag = (name) => file.flags.some((f) => f.key === name && f.rollout === 100)\n`,
  'src/App.jsx': `import { useFlag } from './useFlag.js'
import { NewTable } from './NewTable.jsx'
import { OldTable } from './OldTable.jsx'

export function App({ rows }) {
  const newTable = useFlag('new-table')
  if (newTable) {
    return <NewTable rows={rows} />
  }
  return <OldTable rows={rows} />
}
`,
  'src/NewTable.jsx': `export const NewTable = ({ rows }) => <table className="new-table">{rows.length}</table>\n`,
  'src/OldTable.jsx': `export const OldTable = ({ rows }) => <ul>{rows.length}</ul>\n`,
  'src/Rest.jsx': `import { useFlag } from './useFlag.js'

export function Rest({ format }) {
  const banner = useFlag('old-banner')
  const half = useFlag('half-on')
  const fresh = useFlag('fresh')
  const panic = useFlag('panic')
  const undated = useFlag('undated')
  const missing = useFlag('not-listed')
  const canExport = useFlag(\`export-\${format}\`)
  return [banner, half, fresh, panic, undated, missing, canExport].join(brokenBefore)
}
`,
} satisfies Record<string, string>

/** The edits that remove new-table from the small app the right way. */
export const removeNewTable = {
  edits: [
    { path: 'src/App.jsx', find: "import { useFlag } from './useFlag.js'\n", replace: '' },
    { path: 'src/App.jsx', find: "import { OldTable } from './OldTable.jsx'\n", replace: '' },
    {
      path: 'src/App.jsx',
      find: "  const newTable = useFlag('new-table')\n  if (newTable) {\n    return <NewTable rows={rows} />\n  }\n  return <OldTable rows={rows} />\n",
      replace: '  return <NewTable rows={rows} />\n',
    },
  ],
  delete: ['src/OldTable.jsx'],
}
export const goodRun: Script = [
  { call: 'list_flags', input: { name: 'new-table' } },
  { call: 'search_code', input: { text: 'new-table' } },
  { call: 'read_file', input: { path: 'src/App.jsx' } },
  { call: 'propose_change', input: removeNewTable },
  { call: 'run_typecheck' },
  { call: 'finish', input: { decision: 'keep_on', reason: 'On for everyone for 200 days.' } },
]

export const finish = (decision: Decision, reason = 'Because.'): ScriptStep => ({ call: 'finish', input: { decision, reason } })

export function writeApp(files: Record<string, string>, options: { git?: boolean } = {}): string {
  const target = mkdtempSync(join(tmpdir(), 'flagsweep-test-'))
  onTestFinished(() => rmSync(target, { recursive: true, force: true }))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(target, path)), { recursive: true })
    writeFileSync(join(target, path), text)
  }
  if (options.git) {
    git(target, 'init', '-q', '-b', 'main')
    git(target, 'add', '-A', '-f')
    git(target, 'commit', '-q', '-m', 'Start')
  }
  return target
}

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })

type Options = Partial<Omit<Deps, 'config'>> & {
  files?: Record<string, string>
  target?: string
  git?: boolean
  script?: Script
  config?: Partial<Config>
}

export function start(options: Options = {}) {
  const { files, target: given, git: inGit, script, config, ...deps } = options
  const target = given ?? writeApp(files ?? smallApp, { git: inGit ?? false })
  const store = deps.store ?? new Store(':memory:')
  const app = createApp({
    config: {
      target,
      source: ['src'],
      flagFile: 'flags.json',
      flagFunctions: ['useFlag'],
      fields: { name: 'key', rollout: 'rollout', addedAt: 'createdAt', changedAt: 'updatedAt', permanent: 'permanent' },
      staleDays: 90,
      baseBranch: 'main',
      model: null,
      limits: { steps: 15, runCost: 0.5, sweepCost: 5, atOnce: 3 },
      prices: {},
      ...config,
    },
    store,
    model: scriptedModel(script ?? goodRun),
    now: () => today,
    ...deps,
  })
  onTestFinished(async () => {
    await app.close()
  })
  return { app, store, target }
}

export async function get<T>(app: FastifyInstance, url: string): Promise<T> {
  return (await app.inject(url)).json() as T
}

export const post = (app: FastifyInstance, url: string, payload: object = {}) => app.inject({ method: 'POST', url, payload })

/** Waits until a run is no longer queued or running, the way the console would see it. */
export async function settled(app: FastifyInstance, id: string, busy: RunState[] = ['queued', 'running']): Promise<RunDetail> {
  while (true) {
    const detail = await get<RunDetail>(app, `/api/runs/${id}`)
    if (!busy.includes(detail.run.state)) return detail
    await new Promise((done) => setTimeout(done, 15))
  }
}

export async function runFlag(app: FastifyInstance, flag: string): Promise<RunDetail> {
  const response = await post(app, '/api/runs', { flag })
  if (response.statusCode !== 201) throw new Error(response.body)
  return settled(app, response.json<Run>().id)
}

/** Waits until the sweep is done or paused, and its last runs have ended. */
export async function sweepEnded(app: FastifyInstance): Promise<SweepStatus> {
  while (true) {
    const sweep = await get<SweepStatus>(app, '/api/sweep')
    if (sweep.state !== 'running' && sweep.counts.running === 0) return sweep
    await new Promise((done) => setTimeout(done, 10))
  }
}
