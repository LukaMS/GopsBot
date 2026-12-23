import { expect, test, type Page } from '@playwright/test'

// Plan 6.7: the "ties discard" rule, where a tied prize is lost instead of carried.

async function openHome(page: Page, path = '/') {
  await page.goto(path)
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
}

async function playMatch(page: Page, rounds: number) {
  const table = page.locator('section.table')
  for (let round = 1; round <= rounds; round += 1) {
    await page.getByRole('button', { name: /^Bid .* of spades/ }).first().click()
    await page.getByRole('button', { name: /^Play / }).click()
    await expect(page.locator('.history-list li')).toHaveCount(round, { timeout: 10000 })
    if (round < rounds) {
      await table.click({ position: { x: 12, y: 12 } })
      await expect(table).not.toHaveClass(/is-revealing/, { timeout: 5000 })
    }
  }
}

test('a 7-card Expert match under ties discard plays to the end, and stays out of the main record', async ({ page }) => {
  test.setTimeout(90_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await openHome(page)
  await page.getByRole('button', { name: /^Sprint 7 cards/ }).click()
  await page.getByRole('button', { name: /^Ties discard/ }).click()
  await expect(page.getByRole('button', { name: /^Ties discard/ })).toHaveAttribute('aria-pressed', 'true')
  // Echo plays the standard rule only.
  await expect(page.locator('.adaptive-card')).toBeDisabled()
  await page.getByRole('button', { name: /Expert/ }).first().click()
  await page.getByRole('button', { name: 'Play Expert · 7 cards · ties discard' }).click()
  const shell = page.locator('main.game-shell')
  await expect(shell).toHaveAttribute('data-tie-rule', 'discard', { timeout: 30000 })
  await expect(shell).toHaveAttribute('data-deck-size', '7')
  await expect(page.locator('.rule-chip')).toHaveText('Ties discard')
  await playMatch(page, 7)
  await expect(shell).toHaveAttribute('data-bot-engine', 'exploit')
  await expect(page.getByText(/7-card game complete · ties discard/)).toBeVisible({ timeout: 10000 })
  const link = await page.getByRole('textbox', { name: 'Challenge link' }).inputValue()
  expect(link).toContain('cards=7')
  expect(link).toContain('ties=discard')

  await page.getByRole('button', { name: 'Change difficulty' }).click()
  await expect(page.locator('.quick-record')).toContainText('Quick and ties-discard games:')
  await expect(page.locator('.record-grid')).toContainText('Wins0')
  // The rule is remembered.
  await page.reload()
  await expect(page.getByRole('button', { name: /^Ties discard/ })).toHaveAttribute('aria-pressed', 'true')
  expect(errors).toEqual([])
})

test('a resumed discard match shows its lost tie: no carry, a struck prize and fewer points in play', async ({ page }) => {
  await page.goto('/')
  // Seed 7 deals 4, 6, 2, … on 7 cards. Round 1 is won by the bot (1 v 7), round 2 ties on the 2s.
  await page.evaluate(() => {
    localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, preferredDifficulty: 'beginner', tutorialSeen: true, coachSeen: true, matches: [] }))
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({
      schemaVersion: 1, savedAt: '2026-12-15T10:00:00Z', difficulty: 'beginner', modelVersion: '2.0.0-beginner-deck7-discard',
      seed: 7, bids: [[1, 7], [2, 2]], deckSize: 7, tieRule: 'discard',
    }))
  })
  await page.reload()
  await expect(page.getByText(/7-card game in progress · ties discard/)).toBeVisible()
  await page.getByRole('button', { name: 'Resume match' }).click()
  const shell = page.locator('main.game-shell')
  await expect(shell).toHaveAttribute('data-tie-rule', 'discard', { timeout: 30000 })
  await expect(page.locator('.history-list li').first()).toContainText('6 lost')
  await expect(page.locator('.carry-stack')).toHaveCount(0)
  await expect(page.locator('.prize-card-wrap .eyebrow')).toHaveText('Prize')
  // The helpers name the prize the tie threw away.
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByText('Table helpers').click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.prize-slot.discarded')).toHaveCount(1)
  await expect(page.locator('.prize-legend')).toContainText('Discarded')
})

test('a discard challenge link deals under the rule', async ({ page }) => {
  await openHome(page, '/?seed=42&tier=casual&cards=7&ties=discard')
  await expect(page.getByText(/Challenge · Casual · 7 cards · ties discard/)).toBeVisible()
  await page.getByRole('button', { name: 'Play this deal' }).click()
  const shell = page.locator('main.game-shell')
  await expect(shell).toHaveAttribute('data-tie-rule', 'discard', { timeout: 30000 })
  await expect(shell).toHaveAttribute('data-deck-size', '7')
})
