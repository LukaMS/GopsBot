import { expect, test, type Locator } from '@playwright/test'

// Plans 6.1, 6.14 and 6.15: the coach grades the player's bids after a match, against the bids the
// rival was actually making, marks the rounds that offered little choice, says what the Expert's
// model made of the player, and gives hints on the two lower tiers.

/** The tiles count the rounds with a real choice; the Bests in flat rounds are counted beside them. */
async function gradedBids(review: Locator): Promise<number> {
  const tiles = (await review.locator('.grade-counts strong').allTextContents()).map(Number)
  const flat = Number(await review.locator('.grade-counts').getAttribute('data-flat'))
  return tiles.reduce((total, count) => total + count, 0) + flat
}

// The coach loads the Expert's network next to the rival, which takes a while on a cold runner.
test.describe.configure({ timeout: 90_000 })

test('a hint on Beginner names best play\'s bids and marks them in the hand', async ({ page }) => {
  await page.goto('/')
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await page.getByRole('button', { name: /Beginner Pip/i }).click()
  await page.getByRole('button', { name: 'Play Beginner' }).click()
  await expect(page.locator('.bot-zone .rival-name')).toHaveText('Pip', { timeout: 50000 })

  const hint = page.getByRole('complementary', { name: 'Coach hint' })
  await page.getByRole('button', { name: 'Hint', exact: true }).click()
  await expect(hint).toContainText(/Hint\. Best play (bids|mixes)/, { timeout: 30000 })
  const hinted = page.locator('.human-hand .hinted')
  expect(await hinted.count()).toBeGreaterThan(0)
  expect(await hinted.count()).toBeLessThanOrEqual(3)
  // Every card the hint marks is named in it.
  for (const name of await hinted.locator('.card-corner').allTextContents()) await expect(hint).toContainText(name)

  // Playing a suggested card moves on; the next round starts without a hint.
  await hinted.first().click()
  await page.getByRole('button', { name: /^Play / }).click()
  await expect(page.locator('.round-marker strong')).toHaveText('02', { timeout: 10000 })
  await expect(hint).toBeHidden()
  await expect(page.locator('.human-hand .hinted')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Hint', exact: true })).toBeEnabled()
})

test('the results page reviews the player\'s bids on demand', async ({ page }) => {
  // Seed 42, the first seven rounds won with 13 down to 7, then "Finish now": seven graded bids,
  // five played after the result was settled and the last card.
  await page.goto('/')
  await page.evaluate(() => {
    const bids = [7, 1, 2, 3, 4, 5, 6].map((bot, index) => [13 - index, bot])
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({ schemaVersion: 1, savedAt: new Date().toISOString(), difficulty: 'beginner', modelVersion: 'test', seed: 42, bids }))
  })
  await page.reload()
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await page.getByRole('button', { name: /Resume match/ }).click()
  await expect(page.locator('.round-marker strong')).toHaveText('08', { timeout: 50000 })
  await page.getByRole('button', { name: /Finish now/ }).click()
  await expect(page.getByRole('heading', { name: 'Well played.' })).toBeVisible({ timeout: 15000 })

  const review = page.locator('section.coach-review')
  await expect(review.getByRole('heading', { name: 'Coach’s review' })).toBeVisible()
  await review.getByRole('button', { name: 'Review my bids' }).click()
  await expect(review.getByRole('list', { name: 'Your bids by grade' })).toBeVisible({ timeout: 30000 })
  // The bids are graded against what Pip was bidding, with the perfect-play grades beside them.
  await expect(review).toContainText('7 bids graded against the bids Pip was making; 6 not graded (after the result was settled, the last card).')
  await expect(review.locator('.grade-counts span')).toHaveText(['Best', 'Good', 'Inaccuracy', 'Missed chance', 'Mistake', 'Blunder'])
  expect(await gradedBids(review)).toBe(7)
  // Pip keeps no model of the player, so there is nothing to say about being read.
  await expect(review.locator('.coach-read')).toHaveCount(0)
  await expect(review.locator('.coach-review-perfect')).toContainText(/Against perfect play: \d+ (Best|Good|Inaccuracy|Mistake|Blunder)/)
  // Spending the King on a 3 prize in round 1 is the kind of bid the coach flags, and it says why in terms of Pip.
  const costly = review.getByRole('list', { name: 'Bids that cost the most' })
  await expect(costly).toContainText('Round 1')
  await expect(costly.locator('li').first()).toContainText(/You bid K on the 3 prize\. Pip.* takes the pot .* of your win chance/)

  await page.getByText('Round by round').click()
  const rows = page.locator('.round-recap tbody tr')
  await expect(rows).toHaveCount(13)
  await expect(page.locator('.round-recap thead')).toContainText('Coach')
  await expect(rows.nth(9).locator('td.grade')).toHaveText('Decided')
  await expect(rows.nth(12).locator('td.grade')).toHaveText('Last card')
  // Every graded round says how much choice the hand offered.
  await expect(rows.nth(0).locator('td.grade .grade-choice')).toHaveText(/^(\d+ of 13|all 13) cards fine$/)
  await expect(rows.nth(9).locator('td.grade .grade-choice')).toHaveCount(0)
  await expect(page.locator('.round-recap-note')).toContainText('A round is flat when at least two thirds were.')
})

test('a resumed match against the Expert is reviewed against the bids it was making', async ({ page }) => {
  // The Expert reads the player as the match goes, so the resume brings it up to date with the seven
  // rounds played, and the review replays all thirteen through an engine of its own.
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await page.evaluate(() => {
    const bids = [7, 1, 2, 3, 4, 5, 6].map((bot, index) => [13 - index, bot])
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({ schemaVersion: 1, savedAt: new Date().toISOString(), difficulty: 'expert', modelVersion: 'test', seed: 42, bids }))
  })
  await page.reload()
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await page.getByRole('button', { name: /Resume match/ }).click()
  await expect(page.locator('.round-marker strong')).toHaveText('08', { timeout: 50000 })
  await expect(page.locator('.bot-zone .rival-name')).toHaveText('Sable')
  await page.getByRole('button', { name: /Finish now/ }).click()
  await expect(page.getByRole('heading', { name: 'Well played.' })).toBeVisible({ timeout: 30000 })
  await expect(page.locator('main.results-page')).toBeVisible()

  const review = page.locator('section.coach-review')
  await expect(review).toContainText('grades each of your bids against what Sable was actually bidding')
  await review.getByRole('button', { name: 'Review my bids' }).click()
  await expect(review.getByRole('list', { name: 'Your bids by grade' })).toBeVisible({ timeout: 60000 })
  await expect(review).toContainText('7 bids graded against the bids Sable was making')
  await expect(review.locator('.grade-counts strong')).toHaveCount(6)
  expect(await gradedBids(review)).toBe(7)
  // Sable keeps a model of the player, so the review says what it made of these bids.
  await expect(review.locator('.coach-read')).toContainText('How readable you were')
  expect(errors).toEqual([])
})

test('a prize-matching match against the Expert is called readable, and its flat rounds are marked', async ({ page }) => {
  // Seed 42: the player bids the prize itself every round and the rival one over it where it can
  // (its Ace on the King). Twelve rounds are saved; the thirteenth is the forced last card.
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await page.evaluate(() => {
    const bids = [[3, 4], [12, 13], [1, 2], [11, 12], [13, 1], [4, 5], [9, 10], [5, 6], [2, 3], [7, 8], [10, 11], [6, 7]]
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({ schemaVersion: 1, savedAt: new Date().toISOString(), difficulty: 'expert', modelVersion: 'test', seed: 42, bids }))
  })
  await page.reload()
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await page.getByRole('button', { name: /Resume match/ }).click()
  await expect(page.locator('.round-marker strong')).toHaveText('13', { timeout: 50000 })
  await page.getByRole('button', { name: /^Bid .* of spades/ }).first().click()
  await page.getByRole('button', { name: /^Play / }).click()
  await expect(page.locator('main.results-page')).toBeVisible({ timeout: 30000 })

  const review = page.locator('section.coach-review')
  await review.getByRole('button', { name: 'Review my bids' }).click()
  await expect(review.getByRole('list', { name: 'Your bids by grade' })).toBeVisible({ timeout: 60000 })
  // Nine bids are graded; the match was settled after round 9.
  await expect(review).toContainText('9 bids graded against the bids Sable was making; 4 not graded (after the result was settled, the last card).')
  expect(await gradedBids(review)).toBe(9)

  // What Sable's model made of the player, and from which round.
  const read = review.locator('.coach-read')
  await expect(read).toHaveAttribute('data-read', 'matcher')
  await expect(read).toContainText('Sable read you as a prize-matcher by round 4.')
  await expect(read).toContainText('After your first 3 bids it was at least 90% sure that your bids follow the prize')
  await expect(read).toContainText('all 12 were within one of the prize')

  // The rounds played well behind offered no real choice: they are flat, and left out of the tiles.
  const flat = Number(await review.locator('.grade-counts').getAttribute('data-flat'))
  expect(flat).toBeGreaterThanOrEqual(3)
  await expect(review.locator('.coach-review-flat')).toContainText(`${flat} flat rounds: ${flat} more bids were Best in rounds where at least two thirds of your hand was as good as the best card.`)
  await page.getByText('Round by round').click()
  const rows = page.locator('.round-recap tbody tr')
  await expect(rows.nth(5).locator('td.grade')).toHaveClass(/grade-flat/)
  await expect(rows.nth(5).locator('td.grade')).toContainText('Best · flat')
  await expect(rows.nth(5).locator('td.grade .grade-choice')).toHaveText('all 8 cards fine')
  // Round 1 had a real choice: only a few of the thirteen cards were as good as the best.
  await expect(rows.nth(0).locator('td.grade')).not.toHaveClass(/grade-flat/)
  await expect(rows.nth(0).locator('td.grade .grade-choice')).toHaveText(/^\d of 13 cards fine$/)
  await expect(page.locator('.round-recap td.grade-flat')).toHaveCount(flat)
  expect(errors).toEqual([])
})
