import { describe, expect, test } from 'vitest'
import { cases } from '../src/evals/cases.ts'
import { frozenApp } from './evals-helpers.ts'
import { correct } from './evals-solutions.ts'

const grade = frozenApp()

describe('a right answer passes every check', () => {
  test.concurrent.each(cases.map((c) => c.id))('%s', async (id) => {
    const result = await grade(id, correct[id]!)
    expect(result.checks.filter((c) => !c.ok)).toEqual([])
    expect(result.passed).toBe(true)
  }, 60_000)
})
