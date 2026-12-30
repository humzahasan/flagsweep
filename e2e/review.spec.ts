import { expect, test } from '@playwright/test'
import { git } from '../server/test/small-app.ts'

const target = process.env.E2E_TARGET!

test('from starting a run, on a phone and with the keyboard, to a rejection with a reason', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByRole('button', { name: 'Start run for new-table' }).focus()
  await page.keyboard.press('Enter')

  await expect(page.getByRole('heading', { name: 'new-table' })).toBeVisible()
  const reject = page.getByRole('button', { name: 'Reject…' })
  await expect(reject).toBeVisible({ timeout: 15_000 })
  await reject.focus()
  await page.keyboard.press('Enter')

  const reason = page.getByLabel('Why do you reject this diff?')
  await expect(reason).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(reason).toBeVisible() // An empty reason isn't accepted.

  await reason.fill('Sales still demos the old table.')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(page.getByText('You rejected this diff')).toBeVisible()
  expect(git(target, 'branch', '--list', 'flagsweep/*')).toBe('')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('from starting a run to approving its diff', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /(Start run|Run again) for new-table/ }).click()

  // The steps arrive while the run works.
  await expect(page.getByText(/Working on step \d/)).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Remove the flag, keep the “on” code' })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('Code check passed')).toBeVisible()
  await expect(page.getByText('This is a lighter check, because JavaScript has no types.')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Changes in src/App.jsx' })).toContainText("useFlag('new-table')")

  await page.getByText('Steps', { exact: true }).click()
  await expect(page.getByText('Edited the copy')).toBeVisible()

  await page.getByRole('button', { name: 'Approve and create a branch' }).click()

  await expect(page.getByText('The change is on the local branch flagsweep/remove-new-table')).toBeVisible({ timeout: 15_000 })
  expect(git(target, 'show', 'flagsweep/remove-new-table:src/App.jsx')).not.toContain('new-table')
  expect(git(target, 'show', 'main:src/App.jsx')).toContain('new-table')
})
