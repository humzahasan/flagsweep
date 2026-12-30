import { describe, expect, test } from 'vitest'
import { frozenApp } from './evals-helpers.ts'
import { alsoCorrect } from './evals-solutions.ts'

const grade = frozenApp()

describe('a removal written another way passes too', () => {
  test.concurrent.each(Object.keys(alsoCorrect))('%s', async (id) => {
    const result = await grade(id, alsoCorrect[id]!)
    expect(result.checks.filter((c) => !c.ok)).toEqual([])
  }, 60_000)
})
