import { createRequire } from 'node:module'
import { expect, test, type Page } from '@playwright/test'

const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js')

// Plan 6.6: watch two bots play a full match with commentary.

async function openHome(page: Page) {
  await page.goto('/')
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
}

async function startWatching(page: Page, left?: string, right?: string) {
  await openHome(page)
  if (left) await page.getByRole('group', { name: 'Left player' }).getByRole('button', { name: new RegExp(left) }).click()
  if (right) await page.getByRole('group', { name: 'Right player' }).getByRole('button', { name: new RegExp(right) }).click()
  await page.getByRole('button', { name: /Watch this match/ }).click()
  await expect(page.locator('main.watch-shell')).toHaveAttribute('data-watch-status', 'ready', { timeout: 30000 })
}

test('two bots play a whole match with commentary, stepped by hand', async ({ page }) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await startWatching(page, 'Sable', 'Mara')
  const shell = page.locator('main.watch-shell')
  // Hold the match while stepping through it.
  await page.getByRole('button', { name: 'Pause' }).click()
  await expect(page.getByRole('button', { name: 'Play on' })).toBeVisible()
  await expect(page.locator('.watch-commentary')).toContainText('Round 1:')
  for (let round = 1; round <= 13; round += 1) {
    await page.getByRole('button', { name: 'Next round' }).click()
    await expect(shell).toHaveAttribute('data-watch-round', String(round), { timeout: 15000 })
    const commentary = page.locator('.watch-commentary')
    await expect(commentary.locator('p:not(.eyebrow)').first()).toContainText(/Sable|Mara|Both play/)
    await expect(page.locator('.watch-log li')).toHaveCount(round)
  }
  await expect(page.getByRole('heading', { name: /wins \d+–\d+|An even table/ })).toBeVisible()
  await expect(page.locator('.watch-summary .score-chart')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Next round' })).toHaveCount(0)
  // The log lists every round, newest first.
  await expect(page.locator('.watch-log li').first().locator('.watch-log-round')).toHaveText('13')
  expect(errors).toEqual([])
})

test('the match plays on by itself at fast speed and a new deal starts over', async ({ page }) => {
  test.setTimeout(120_000)
  await startWatching(page, 'Mara', 'Juno')
  const shell = page.locator('main.watch-shell')
  await page.getByRole('button', { name: 'Fast' }).click()
  await expect(shell).toHaveAttribute('data-watch-round', /^[3-9]$|^1[0-3]$/, { timeout: 40000 })
  await page.getByRole('button', { name: 'New deal' }).first().click()
  await expect(shell).toHaveAttribute('data-watch-round', '0', { timeout: 30000 })
  await expect(page.locator('.watch-log')).toHaveCount(0)
})

test('two players of one tier are told apart, and Back to home works', async ({ page }) => {
  await startWatching(page, 'Sable', 'Sable')
  await expect(page.locator('.watch-player strong').first()).toHaveText('Sable (left)')
  await expect(page.locator('.watch-player strong').last()).toHaveText('Sable (right)')
  await page.getByRole('button', { name: 'Return to home' }).click()
  await expect(page.getByRole('heading', { name: /Learn by watching/ })).toBeVisible()
})

test('a watched match meets WCAG AA', async ({ page }) => {
  test.setTimeout(90_000)
  await startWatching(page, 'Sable', 'Mara')
  await page.getByRole('button', { name: 'Pause' }).click()
  await page.getByRole('button', { name: 'Next round' }).click()
  await expect(page.locator('main.watch-shell')).toHaveAttribute('data-watch-round', '1', { timeout: 15000 })
  await page.waitForTimeout(800)
  await page.addScriptTag({ path: axePath })
  const violations = await page.evaluate(async () => {
    const { axe } = window as unknown as { axe: { run: (context: Document, options: object) => Promise<{ violations: Array<{ id: string; nodes: Array<{ target: unknown[] }> }> }> } }
    const results = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })
    return results.violations.flatMap(({ id, nodes }) => nodes.map(({ target }) => `${id}: ${target.join(' ')}`))
  })
  expect(violations).toEqual([])
})
