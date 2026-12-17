import { expect, test, type Page } from '@playwright/test'

// Plan 6.5: Echo, the adaptive rival, learns from the bids saved with earlier matches.

/** Two finished matches whose bids were saved: both sides bid 1 up to K, so every round ties and nobody clinches early. */
function seededData() {
  const bids = Array.from({ length: 13 }, (_, index) => [index + 1, index + 1])
  const match = (id: string, seed: number) => ({ id, playedAt: '2026-12-01T10:00:00.000Z', difficulty: 'skilled', modelVersion: 'v', humanScore: 40, botScore: 51, result: 'bot', seed, bids })
  return { schemaVersion: 1, preferredDifficulty: 'casual', tutorialSeen: true, coachSeen: true, matches: [match('a', 11), match('b', 12)] }
}

async function playRound(page: Page, round: number) {
  await page.getByRole('button', { name: /^Bid .* of spades/ }).first().click()
  await page.getByRole('button', { name: /^Play / }).click()
  await expect(page.locator('.history-list li')).toHaveCount(round, { timeout: 10000 })
  if (round < 13) {
    const table = page.locator('section.table')
    await table.click({ position: { x: 12, y: 12 } })
    await expect(table).not.toHaveClass(/is-revealing/, { timeout: 5000 })
  }
}

test('Echo studies the saved bids, plays a full match, and the habits card follows', async ({ page }) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript((data) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('gops.player-data.v1', JSON.stringify(data))
      sessionStorage.setItem('seeded', '1')
    }
  }, seededData())
  await page.goto('/')

  const card = page.locator('.adaptive-card')
  await expect(card).toContainText(/Has studied \d+ of your bids from 2 matches/)
  const habits = page.getByTestId('habits')
  await expect(habits).toContainText('Your habits')
  await expect(habits.getByRole('img')).toHaveAttribute('aria-label', /Your average bid for each prize/)
  // Echo has no fixed strength, so it isn't on the rating ladder and Watch mode doesn't offer it.
  await expect(page.locator('.watch-section').getByText('Echo')).toHaveCount(0)

  await card.click()
  await expect(card).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Play Adaptive' }).click()
  await expect(page.locator('.bot-zone .rival-name')).toHaveText(/Echo/, { timeout: 30000 })
  const shell = page.locator('main.game-shell')
  for (let round = 1; round <= 13; round += 1) {
    await playRound(page, round)
    await expect(shell).toHaveAttribute('data-bot-engine', 'adaptive')
  }
  await expect(page.getByText(/Match complete/)).toBeVisible({ timeout: 10000 })

  // The coach replays Echo from what it had learned when the match began (plan 6.14).
  const review = page.locator('section.coach-review')
  await review.getByRole('button', { name: 'Review my bids' }).click()
  await expect(review.getByRole('list', { name: 'Your bids by grade' })).toBeVisible({ timeout: 60000 })
  await expect(review).toContainText('graded against the bids Echo was making')

  await page.getByRole('button', { name: 'Change difficulty' }).click()
  await expect(page.locator('.adaptive-card')).toContainText(/from 3 matches/)
  await expect(page.locator('.tier-table, .record-detail').getByText('Echo').first()).toBeVisible()
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('gops.player-data.v1')!).matches[0])
  expect(stored).toMatchObject({ difficulty: 'adaptive', modelVersion: expect.stringMatching(/-adaptive$/) })
  expect(stored.bids).toHaveLength(13)
  expect(errors).toEqual([])
})
