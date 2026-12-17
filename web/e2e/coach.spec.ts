import { expect, test } from '@playwright/test'

// Plans 6.1 and 6.14: the coach grades the player's bids after a match, against the bids the rival
// was actually making, and gives hints on the two lower tiers.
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
  const counts = (await review.locator('.grade-counts strong').allTextContents()).map(Number)
  expect(counts.reduce((total, count) => total + count, 0)).toBe(7)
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
  const counts = (await review.locator('.grade-counts strong').allTextContents()).map(Number)
  expect(counts).toHaveLength(6)
  expect(counts.reduce((total, count) => total + count, 0)).toBe(7)
  expect(errors).toEqual([])
})
