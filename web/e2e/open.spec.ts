import { expect, test, type Page } from '@playwright/test'

// Plan 6.7: open hand, where the whole prize deck is dealt face up, in order, before round 1.

async function openHome(page: Page, path = '/') {
  await page.goto(path)
  const closeTutorial = page.getByRole('button', { name: 'Close' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
}

async function playMatch(page: Page, rounds: number, onRound?: (round: number) => Promise<void>) {
  const table = page.locator('section.table')
  for (let round = 1; round <= rounds; round += 1) {
    await onRound?.(round)
    await page.getByRole('button', { name: /^Bid .* of spades/ }).first().click()
    await page.getByRole('button', { name: /^Play / }).click()
    await expect(page.locator('.history-list li')).toHaveCount(round, { timeout: 10000 })
    if (round < rounds) {
      await table.click({ position: { x: 12, y: 12 } })
      await expect(table).not.toHaveClass(/is-revealing/, { timeout: 5000 })
    }
  }
}

test('a 7-card open-order Expert match shows the order, plays to the end, and stays out of the main record', async ({ page }) => {
  test.setTimeout(90_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await openHome(page)
  await page.getByRole('button', { name: /^Sprint 7 cards/ }).click()
  await page.getByRole('button', { name: /^Open order/ }).click()
  await expect(page.getByRole('button', { name: /^Open order/ })).toHaveAttribute('aria-pressed', 'true')
  // Echo plays the standard game only.
  await expect(page.locator('.adaptive-card')).toBeDisabled()
  await expect(page.locator('.adaptive-card')).toContainText('Plays the full game with the standard rules only.')
  await page.getByRole('button', { name: /Expert/ }).first().click()
  await page.getByRole('button', { name: 'Play Sable · 7 cards · open order' }).click()
  const shell = page.locator('main.game-shell')
  await expect(shell).toHaveAttribute('data-prize-order', 'open', { timeout: 30000 })
  await expect(shell).toHaveAttribute('data-deck-size', '7')
  await expect(page.locator('.rule-chip')).toHaveText('Open order')
  await playMatch(page, 7, async (round) => {
    // Every prize after the current one is face up, and the queue shrinks by one each round.
    if (round < 7) await expect(page.locator('.queue-card')).toHaveCount(7 - round)
    else await expect(page.locator('.prize-queue')).toContainText('Last prize')
  })
  await expect(shell).toHaveAttribute('data-bot-engine', 'exploit')
  await expect(page.getByText(/Match complete · Expert · 7 cards · open order/)).toBeVisible({ timeout: 10000 })
  const link = await page.getByRole('textbox', { name: 'Challenge link' }).inputValue()
  expect(link).toContain('cards=7')
  expect(link).toContain('order=open')

  await page.getByRole('button', { name: 'Change rival' }).click()
  await expect(page.locator('.quick-record')).toContainText('Quick and open-order games:')
  await expect(page.locator('.record-grid')).toHaveCount(0)
  // The choice is remembered.
  await page.reload()
  await expect(page.getByRole('button', { name: /^Open order/ })).toHaveAttribute('aria-pressed', 'true')
  expect(errors).toEqual([])
})

test('a resumed open-order match shows the rest of the deal in order', async ({ page }) => {
  await page.goto('/')
  // Seed 8 deals 4, 1, 8, 9, 7, 5, 3, 6, 2 on 9 cards; after two rounds the 8 is on the table.
  await page.evaluate(() => {
    localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, preferredDifficulty: 'beginner', tutorialSeen: true, coachSeen: true, matches: [] }))
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({
      schemaVersion: 1, savedAt: '2026-12-16T10:00:00Z', difficulty: 'skilled', modelVersion: '2.0.0-skilled-deck9-open',
      seed: 8, bids: [[1, 2], [2, 1]], deckSize: 9, prizeOrder: 'open',
    }))
  })
  await page.reload()
  await expect(page.getByText(/Match in progress · .* · 9 cards · open order/)).toBeVisible()
  await page.getByRole('button', { name: 'Resume match' }).click()
  const shell = page.locator('main.game-shell')
  await expect(shell).toHaveAttribute('data-prize-order', 'open', { timeout: 30000 })
  await expect(page.getByRole('list', { name: 'Prizes to come, in order: 9, 7, 5, 3, 6, 2' })).toBeVisible()
  await expect(page.locator('.queue-card.next')).toHaveText('9')
  await expect(page.locator('.prize-queue')).toContainText('32 pts')
})

test('an open-order challenge link deals with the order face up, and the rules combine', async ({ page }) => {
  await openHome(page, '/?seed=42&tier=casual&order=open&ties=discard')
  await expect(page.getByText(/Challenge · Casual · open order · ties discard/)).toBeVisible()
  await page.getByRole('button', { name: 'Play this deal' }).click()
  const shell = page.locator('main.game-shell')
  await expect(shell).toHaveAttribute('data-prize-order', 'open', { timeout: 30000 })
  await expect(shell).toHaveAttribute('data-tie-rule', 'discard')
  await expect(page.locator('.rule-chip .rule-part')).toHaveText(['Open order', 'Ties discard'])
  // Seed 42 deals the 3 first, then Q, A, J, K, …
  await expect(page.locator('.queue-card').first()).toHaveText('Q')
  await expect(page.locator('.queue-card')).toHaveCount(12)
  // The coach reads the position with the open-order Expert's network, order and all.
  await page.getByRole('button', { name: 'Hint' }).click()
  await expect(page.locator('.coach-hint')).toContainText(/Best (bid|mix)/, { timeout: 20000 })
})
