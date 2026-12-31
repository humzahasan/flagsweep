import { useMemo } from 'react'

type Line = { kind: 'add' | 'cut' | 'same'; before: number | null; after: number | null; text: string }
type File = { path: string; deleted: boolean; added: number; cut: number; hunks: Line[][] }

export function parseDiff(diff: string): File[] {
  const files: File[] = []
  let before = 0
  let after = 0
  let hunk: Line[] | null = null
  for (const line of diff.replace(/\n$/, '').split('\n')) {
    const file = files.at(-1)
    if (line.startsWith('diff --git ')) {
      files.push({ path: line.slice(line.lastIndexOf(' b/') + 3), deleted: false, added: 0, cut: 0, hunks: [] })
      hunk = null
    } else if (!file) {
      continue
    } else if (line.startsWith('@@')) {
      const [, from, to] = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line)!
      before = Number(from)
      after = Number(to)
      file.hunks.push((hunk = []))
    } else if (!hunk) {
      if (line.startsWith('deleted file')) file.deleted = true
    } else if (line.startsWith('+')) {
      hunk.push({ kind: 'add', before: null, after: after++, text: line.slice(1) })
      file.added++
    } else if (line.startsWith('-')) {
      hunk.push({ kind: 'cut', before: before++, after: null, text: line.slice(1) })
      file.cut++
    } else if (line.startsWith(' ')) {
      hunk.push({ kind: 'same', before: before++, after: after++, text: line.slice(1) })
    }
  }
  // The code is what a reviewer has to judge, so it comes before deleted files and the flag file.
  const rank = (file: File) => (/\.(jsonc?|xml)$/i.test(file.path) ? 2 : file.deleted ? 1 : 0)
  return files.sort((a, b) => rank(a) - rank(b))
}

const signs = { add: '+', cut: '−', same: ' ' }
const spoken = { add: 'added', cut: 'removed', same: '' }

export function Diff({ diff }: { diff: string }) {
  const files = useMemo(() => parseDiff(diff), [diff])
  return (
    <div className="diff">
      {files.map((file) => (
        <details key={file.path} open={!file.deleted}>
          <summary>
            <code>{file.path}</code>
            {file.deleted && <span className="tag bad">deleted</span>}
            <span className="diff-count">
              {file.added > 0 && <span className="plus">+{file.added}</span>} {file.cut > 0 && <span className="minus">−{file.cut}</span>}
            </span>
          </summary>
          <div className="diff-code" tabIndex={0} role="region" aria-label={`Changes in ${file.path}`}>
            <table>
              {file.hunks.map((lines, i) => (
                <tbody key={i}>
                  {lines.map((line, j) => (
                    <tr key={j} className={line.kind}>
                      <td className="number">{line.before}</td>
                      <td className="number">{line.after}</td>
                      <td className="sign" aria-label={spoken[line.kind]}>{signs[line.kind]}</td>
                      <td className="code">{line.text || ' '}</td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        </details>
      ))}
    </div>
  )
}
