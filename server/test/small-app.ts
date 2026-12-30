import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Script, ScriptStep } from '../src/models/scripted.ts'
import type { Decision } from '../src/types.ts'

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

export function writeFiles(target: string, files: Record<string, string>, options: { git?: boolean } = {}): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(target, path)), { recursive: true })
    writeFileSync(join(target, path), text)
  }
  if (!options.git) return
  git(target, 'init', '-q', '-b', 'main')
  git(target, 'add', '-A', '-f')
  git(target, 'commit', '-q', '-m', 'Start')
}

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })
