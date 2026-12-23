import { expect, test, type Locator, type Page } from '@playwright/test'

// The coach: hints on the two easier rivals, and the review of the bids after a match (plan P8.3).

async function gradedBids(review: Locator): Promise<number> {
  return (await review.locator('.grade-counts strong').allTextContents()).map(Number).reduce((total, count) => total + count, 0)
}

/** Open the app with a match in progress, and take a seat again. */
async function resume(page: Page, difficulty: string, bids: number[][], extra: object = {}) {
  await page.goto('/')
  await page.evaluate((match) => localStorage.setItem('gops.match-in-progress.v1', JSON.stringify(match)), {
    schemaVersion: 1, savedAt: '2026-12-22T00:00:00.000Z', difficulty, modelVersion: 'test', seed: 42, bids, ...extra,
  })
  await page.reload()
  await page.getByRole('button', { name: /Resume match/ }).click()
  await expect(page.locator('.human-hand button').first()).toBeVisible({ timeout: 50000 })
}

async function playLastCard(page: Page) {
  await page.getByRole('button', { name: /^Bid .* of spades/ }).first().click()
  await page.getByRole('button', { name: /^Play / }).click()
  await expect(page.locator('main.results-page')).toBeVisible({ timeout: 30000 })
}

async function startReview(page: Page): Promise<Locator> {
  const review = page.locator('section.coach-review')
  await review.getByRole('button', { name: 'Review my bids' }).click()
  await expect(review.getByRole('list', { name: 'Your bids by grade' })).toBeVisible({ timeout: 60000 })
  return review
}

// The coach loads the Expert's network next to the rival, which takes a while on a cold runner.
test.describe.configure({ timeout: 90_000 })

test('a hint on Beginner names best play\'s bids and marks them in the hand', async ({ page }) => {
  await page.goto('/')
  const closeTutorial = page.getByRole('button', { name: 'Close' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await page.getByRole('button', { name: /^Pip Beginner A friendly/ }).click()
  await page.getByRole('button', { name: 'Play Pip' }).click()
  await expect(page.locator('.bot-zone .rival-name')).toHaveText('Pip', { timeout: 50000 })

  const hint = page.getByRole('complementary', { name: 'Coach hint' })
  await page.getByRole('button', { name: 'Hint', exact: true }).click()
  await expect(hint).toContainText(/Best (bid|mix):/, { timeout: 30000 })
  const hinted = page.locator('.human-hand .hinted')
  expect(await hinted.count()).toBeGreaterThan(0)
  expect(await hinted.count()).toBeLessThanOrEqual(3)
  // Every card the hint marks is named in it.
  for (const name of await hinted.locator('.card-corner').allTextContents()) await expect(hint).toContainText(name)

  // Playing a suggested card moves on; the next round starts without a hint.
  await hinted.first().click()
  await page.getByRole('button', { name: /^Play / }).click()
  await expect(page.locator('.round-marker strong')).toHaveText('2', { timeout: 10000 })
  await expect(hint).toBeHidden()
  await expect(page.locator('.human-hand .hinted')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Hint', exact: true })).toBeEnabled()
})

test('the review grades the bids that counted and explains the bad ones', async ({ page }) => {
  // Seed 42, the first seven rounds won with 13 down to 7, then "Finish now": seven graded bids,
  // five played after the match was decided and the last card.
  await resume(page, 'beginner', [7, 1, 2, 3, 4, 5, 6].map((bot, index) => [13 - index, bot]))
  await page.getByRole('button', { name: /Finish now/ }).click()
  await expect(page.getByRole('heading', { name: /^You beat / })).toBeVisible({ timeout: 15000 })
  await expect(page.locator('section.coach-review')).toContainText('See which of your bids were good, and what would have been better.')

  const review = await startReview(page)
  await expect(review.locator('.grade-counts span')).toHaveText(['Good', 'Inaccuracy', 'Mistake', 'Blunder'])
  expect(await gradedBids(review)).toBe(7)
  await expect(review).toContainText(/\d of your 7 bids were good\./)
  await expect(review).toContainText('Bids after the match was decided, and the last card, aren’t graded.')
  // The King on a 3 is the worst of them.
  const errors = review.getByRole('list', { name: 'Bids that could have been better' })
  await expect(errors.locator('li').first()).toContainText(/Round 1 · Blunder\s*You bid K on the 3 prize, and your chance to win went from 50% to \d+%\. An? \S+ was better/)

  await page.getByText('Round by round').click()
  const rows = page.locator('.round-recap tbody tr')
  await expect(rows).toHaveCount(13)
  await expect(rows.nth(0).locator('td.grade')).toHaveText(/^Blunder\S+ was better$/)
  await expect(rows.nth(9).locator('td.grade')).toHaveText('Decided')
  await expect(rows.nth(12).locator('td.grade')).toHaveText('Last card')
})

test('a player who matches the prize is told so, and nothing is blamed on them', async ({ page }) => {
  // The player bids the prize itself every round, and Sable one over it where it can.
  await resume(page, 'expert', [[3, 4], [12, 13], [1, 2], [11, 12], [13, 1], [4, 5], [9, 10], [5, 6], [2, 3], [7, 8], [10, 11], [6, 7]])
  // From here on: WebKit also reports the downloads that the reload cut off.
  const problems: string[] = []
  page.on('pageerror', (error) => problems.push(error.message))
  await playLastCard(page)
  const review = await startReview(page)
  // The match was decided after round 9.
  expect(await gradedBids(review)).toBe(9)
  const pattern = review.locator('.coach-pattern')
  await expect(pattern).toContainText('You were easy to read.')
  await expect(pattern).toContainText('All 9 bids were within one of the prize.')
  // Sable changes how it bids as it reads the player, so nobody could have guessed its card.
  await expect(review).not.toContainText('Where you could have guessed')
  expect(problems).toEqual([])
})

test('a rival that gives its card away is pointed out', async ({ page }) => {
  // Mara bids the card nearest the prize every round, and the player near it.
  await resume(page, 'skilled', [[4, 3], [13, 12], [2, 1], [10, 11], [12, 13], [3, 4], [7, 9], [6, 5], [8, 2], [5, 7], [9, 10], [11, 6]])
  await playLastCard(page)
  const review = await startReview(page)
  const reads = review.locator('.coach-read').filter({ hasText: 'Where you could have guessed Mara’s card' })
  await expect(reads.locator('li').first()).toContainText(/Round 5\. Mara was likely to bid K\. An A instead of the Q would have raised your chance to win from .*% to .*%\./)
  expect(await reads.locator('li').count()).toBeLessThanOrEqual(3)
})

test('a short open-order match with discarded ties is reviewed by its own rules', async ({ page }) => {
  await resume(page, 'expert', [[7, 1], [1, 7], [2, 3], [3, 2], [4, 5], [5, 4]], { deckSize: 7, tieRule: 'discard', prizeOrder: 'open' })
  await playLastCard(page)
  const review = await startReview(page)
  expect(await gradedBids(review)).toBeGreaterThan(0)
})
