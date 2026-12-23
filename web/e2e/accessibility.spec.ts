import { createRequire } from 'node:module'
import { expect, test, type Page } from '@playwright/test'

const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js')

// A win, a loss and a carry, so the ledger and the prize strip show every outcome.
const SAVED_MATCH = {
  schemaVersion: 1,
  savedAt: '2026-01-01T00:00:00.000Z',
  difficulty: 'beginner',
  modelVersion: 'beginner-v1',
  seed: 42,
  bids: [[9, 2], [2, 9], [5, 5]],
}

async function expectNoViolations(page: Page) {
  // Let colour transitions finish; axe reads them mid-flight otherwise.
  await page.waitForTimeout(500)
  await page.addScriptTag({ path: axePath })
  const violations = await page.evaluate(async () => {
    const { axe } = window as unknown as { axe: { run: (context: Document, options: object) => Promise<{ violations: Array<{ id: string; nodes: Array<{ target: unknown[] }> }> }> } }
    const results = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })
    return results.violations.flatMap(({ id, nodes }) => nodes.map(({ target }) => `${id}: ${target.join(' ')}`))
  })
  expect(violations).toEqual([])
}

test('meets WCAG AA on the home page, in dialogs and at the table', async ({ page }) => {
  test.setTimeout(90_000)
  await page.goto('/')
  // A first visit: the guided-match button is on the page and no dialog opens by itself.
  await expect(page.getByRole('button', { name: 'Play a guided first match' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expectNoViolations(page)
  await page.evaluate((match) => localStorage.setItem('gops.match-in-progress.v1', JSON.stringify(match)), SAVED_MATCH)
  await page.reload()

  await expectNoViolations(page)
  await page.getByRole('button', { name: 'How to play' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expectNoViolations(page)
  await page.getByRole('button', { name: 'Close tutorial' }).click()

  await page.getByRole('button', { name: 'Settings' }).first().click()
  await expectNoViolations(page)
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: /Resume match/ }).click()
  await expect(page.locator('.bot-zone .rival-name')).toBeVisible({ timeout: 50000 })
  await expectNoViolations(page)
  // And with everything on the table.
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByText('Table helpers').click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('list', { name: 'Prize cards' })).toBeVisible()
  await expectNoViolations(page)
})

test('outcomes never rely on colour alone', async ({ page }) => {
  test.setTimeout(90_000)
  await page.goto('/')
  await page.evaluate((match) => {
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify(match))
    // The prize strip is one of the helpers, which are off until the player turns them on.
    localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, settings: { helpers: true }, matches: [] }))
  }, SAVED_MATCH)
  await page.reload()
  await page.getByRole('button', { name: /Resume match/ }).click()
  await expect(page.locator('.bot-zone .rival-name')).toBeVisible({ timeout: 50000 })

  // The prize strip separates outcomes by shape: filled, outlined, dashed.
  const look = (status: string) => page.locator(`.prize-slot.${status}`).first().evaluate((slot) => {
    const { backgroundColor, borderTopStyle } = getComputedStyle(slot)
    return { filled: backgroundColor !== 'rgba(0, 0, 0, 0)', border: borderTopStyle }
  })
  expect(await look('human')).toMatchObject({ filled: true })
  expect(await look('bot')).toEqual({ filled: false, border: 'solid' })
  expect(await look('carried')).toMatchObject({ border: 'dashed' })

  // The ledger says so in words.
  const ledger = page.locator('.history-list b')
  await expect(ledger).toHaveText(['Tie', 'Lost', 'Won'])
})

test('the coach\'s hint and post-game review meet WCAG AA', async ({ page }) => {
  test.setTimeout(90_000)
  // The clinched seed-42 match from the flows tests, finished at once.
  await page.goto('/')
  await page.evaluate(() => {
    const bids = [7, 1, 2, 3, 4, 5, 6].map((bot, index) => [13 - index, bot])
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({ schemaVersion: 1, savedAt: new Date().toISOString(), difficulty: 'beginner', modelVersion: 'test', seed: 42, bids }))
  })
  await page.reload()
  await page.getByRole('button', { name: /Resume match/ }).click()
  await expect(page.locator('.round-marker strong')).toHaveText('8', { timeout: 50000 })
  await page.getByRole('button', { name: 'Hint', exact: true }).click()
  await expect(page.getByRole('complementary', { name: 'Coach hint' })).toContainText(/Best (bid|mix)/, { timeout: 30000 })
  await expectNoViolations(page)

  await page.getByRole('button', { name: /Finish now/ }).click()
  // A fresh record's first win, so the achievement unlocks (plan 6.10) are checked too.
  await expect(page.getByTestId('match-unlocks')).toBeVisible({ timeout: 15000 })
  await page.getByRole('button', { name: 'Review my bids' }).click()
  await expect(page.getByRole('list', { name: 'Your bids by grade' })).toBeVisible({ timeout: 30000 })
  await page.getByText('Round by round').click()
  await expectNoViolations(page)
})

test('the coach\'s note on how readable the player was, and the flat rounds, meet WCAG AA', async ({ page }) => {
  test.setTimeout(90_000)
  // A prize-matching match against the Expert (plan 6.15), one card from the end.
  await page.goto('/')
  await page.evaluate(() => {
    const bids = [[3, 4], [12, 13], [1, 2], [11, 12], [13, 1], [4, 5], [9, 10], [5, 6], [2, 3], [7, 8], [10, 11], [6, 7]]
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({ schemaVersion: 1, savedAt: new Date().toISOString(), difficulty: 'expert', modelVersion: 'test', seed: 42, bids }))
  })
  await page.reload()
  await page.getByRole('button', { name: /Resume match/ }).click()
  await expect(page.locator('.round-marker strong')).toHaveText('13', { timeout: 50000 })
  await page.getByRole('button', { name: /^Bid .* of spades/ }).first().click()
  await page.getByRole('button', { name: /^Play / }).click()
  await expect(page.locator('main.results-page')).toBeVisible({ timeout: 30000 })
  await page.getByRole('button', { name: 'Review my bids' }).click()
  await expect(page.locator('.coach-read')).toBeVisible({ timeout: 60000 })
  await expect(page.locator('.coach-review-flat')).toBeVisible()
  await page.getByText('Round by round').click()
  await expect(page.locator('.round-recap td.grade-flat').first()).toBeVisible()
  await expectNoViolations(page)
})

test('meets WCAG AA on the home page once today\'s daily deal is played', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => {
    const now = new Date()
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, daily: [{ date, result: 'human', humanScore: 50, botScore: 41, rounds: 'WLWTWWLLWWLWW' }] }))
  })
  await page.reload()
  await expect(page.locator('#daily')).toContainText('You won today’s deal, 50–41.')
  await expectNoViolations(page)
})

test('meets WCAG AA with Echo selected and the habits card showing', async ({ page }) => {
  const bids = Array.from({ length: 13 }, (_, index) => [index + 1, index + 1])
  const match = (id: string, seed: number) => ({ id, playedAt: '2026-12-01T10:00:00.000Z', difficulty: 'expert', modelVersion: 'v', humanScore: 40, botScore: 51, result: 'bot', seed, bids })
  await page.addInitScript((data) => localStorage.setItem('gops.player-data.v1', JSON.stringify(data)), {
    schemaVersion: 1, preferredDifficulty: 'adaptive', tutorialSeen: true, coachSeen: true, matches: [match('a', 3), match('b', 4), match('c', 5)],
  })
  await page.goto('/')
  await expect(page.locator('.adaptive-card')).toHaveAttribute('aria-pressed', 'true')
  await page.getByTestId('habits').getByText('Show as a table').click()
  await expectNoViolations(page)
})

test('meets WCAG AA with a quick game chosen and at a 7-card table (plan 6.7)', async ({ page }) => {
  await page.goto('/')
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await page.getByRole('button', { name: /^Sprint 7 cards/ }).click()
  await expectNoViolations(page)
  await page.getByRole('button', { name: /^Play .* · 7 cards/ }).click()
  await expect(page.locator('main.game-shell')).toHaveAttribute('data-deck-size', '7', { timeout: 30000 })
  await expectNoViolations(page)
})
