import { checkCode, newErrors } from './agent/check.ts'
import type { Workspace } from './agent/workspace.ts'
import type { Config } from './config.ts'
import { readerFor } from './flags/index.ts'
import type { CheckResult, Flag, Language } from './types.ts'

/** Takes entries that the code never mentions out of the flag file, and checks that nothing needed them. */
export async function removeUnused(entries: Flag[], language: Language, workspace: Workspace, config: Config) {
  const names = entries.map((f) => f.name)
  const { flagFile, fields, source } = config
  const before = await checkCode(workspace.target, source)
  await workspace.write(flagFile, readerFor(flagFile).remove(await workspace.read(flagFile), names, fields))
  const errors = newErrors(before, await checkCode(workspace.target, source))
  const check: CheckResult = { ok: errors.length === 0, errors, language }
  const them = names.length === 1 ? 'this entry, and it' : `these ${names.length} entries, and each one`
  const partly = entries.filter((f) => f.rollout !== 0 && f.rollout !== 100).length
  const note = partly ? ` ${partly} of them ${partly === 1 ? 'is' : 'are'} on for only some users.` : ''
  return {
    ok: check.ok,
    reason: check.ok
      ? `The code never mentions ${them} is at least ${config.staleDays} days old.${note} If another app reads this flag file too, check that it doesn’t use them.`
      : `The code check fails without these entries: ${errors[0]}`,
    diff: await workspace.diff(),
    check,
  }
}
