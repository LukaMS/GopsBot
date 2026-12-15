import { expect, test, type Page } from '@playwright/test'

// Plan 6.7: quick games of 9 and 7 cards, each length with tiers of its own.

async function openHome(page: Page) {
  await page.goto('/')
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

test('a 9-card Expert match plays to the end on its own models, and stays out of the full record', async ({ page }) => {
  test.setTimeout(90_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await openHome(page)
  await page.getByRole('button', { name: /^Quick 9 cards/ }).click()
  await expect(page.getByRole('button', { name: /^Quick 9 cards/ })).toHaveAttribute('aria-pressed', 'true')
  // Echo plays full games only.
  await expect(page.locator('.adaptive-card')).toBeDisabled()
  await page.getByRole('button', { name: /Expert/ }).first().click()
  await page.getByRole('button', { name: 'Play Expert · 9 cards' }).click()
  const shell = page.locator('main.game-shell')
  await expect(shell).toHaveAttribute('data-deck-size', '9', { timeout: 30000 })
  await expect(page.locator('.round-marker')).toContainText('/ 9')
  await expect(page.locator('.human-hand [data-rank]')).toHaveCount(9)
  await expect(page.locator('.prize-strip li')).toHaveCount(9)
  await playMatch(page, 9)
  await expect(shell).toHaveAttribute('data-bot-engine', 'exploit')
  await expect(page.getByText(/9-card game complete/)).toBeVisible({ timeout: 10000 })
  expect(await page.getByRole('textbox', { name: 'Challenge link' }).inputValue()).toContain('cards=9')

  await page.getByRole('button', { name: 'Change difficulty' }).click()
  await expect(page.locator('.quick-record')).toContainText('Quick games:')
  await expect(page.locator('.record-grid')).toContainText('Wins0')
  // The length is remembered.
  await page.reload()
  await expect(page.getByRole('button', { name: /^Quick 9 cards/ })).toHaveAttribute('aria-pressed', 'true')
  expect(errors).toEqual([])
})

test('a 7-card match resumes after a reload on the same deck', async ({ page }) => {
  await openHome(page)
  await page.getByRole('button', { name: /^Sprint 7 cards/ }).click()
  await page.getByRole('button', { name: /Beginner/ }).first().click()
  await page.getByRole('button', { name: 'Play Beginner · 7 cards' }).click()
  const shell = page.locator('main.game-shell')
  await expect(shell).toHaveAttribute('data-deck-size', '7', { timeout: 30000 })
  await page.getByRole('button', { name: /^Bid .* of spades/ }).first().click()
  await page.getByRole('button', { name: /^Play / }).click()
  await expect(page.locator('.history-list li')).toHaveCount(1, { timeout: 10000 })
  await expect(shell).toHaveAttribute('data-bot-engine', 'persona')
  await page.reload()
  await expect(page.getByRole('heading', { name: /Round 2 of 7/ })).toBeVisible()
  await page.getByRole('button', { name: 'Resume match' }).click()
  await expect(shell).toHaveAttribute('data-deck-size', '7', { timeout: 30000 })
  await expect(page.locator('.human-hand [data-rank]')).toHaveCount(6)
})

test('a quick challenge link deals the same short deal', async ({ page }) => {
  await page.goto('/?seed=42&tier=casual&cards=7')
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await expect(page.getByText(/Challenge · Casual · 7 cards/)).toBeVisible()
  await page.getByRole('button', { name: 'Play this deal' }).click()
  await expect(page.locator('main.game-shell')).toHaveAttribute('data-deck-size', '7', { timeout: 30000 })
  await expect(page.locator('.human-hand [data-rank]')).toHaveCount(7)
  await expect(page.locator('.round-marker')).toContainText('/ 7')
})

test('a quick-game win earns no achievement and isn’t in the rival table', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.setItem('gops.player-data.v1', JSON.stringify({
    schemaVersion: 1, preferredDifficulty: 'casual', tutorialSeen: true, coachSeen: true,
    matches: [
      { id: 'q', playedAt: '2026-12-15T10:00:00Z', difficulty: 'skilled', modelVersion: '2.0.0-skilled-deck9', humanScore: 25, botScore: 20, result: 'human', deckSize: 9 },
      { id: 'f', playedAt: '2026-12-14T10:00:00Z', difficulty: 'casual', modelVersion: '2.0.0-casual', humanScore: 50, botScore: 41, result: 'human' },
    ],
  })))
  await page.reload()
  await expect(page.locator('.quick-record')).toContainText('1 win, 0 losses, 0 draws')
  const record = page.locator('#statistics')
  await expect(record.getByRole('heading', { name: '2 matches at the table.' })).toBeVisible()
  await expect(record.locator('li', { hasText: 'Beat Juno' })).toContainText('Earned')
  await expect(record.locator('li', { hasText: 'Beat Mara' })).toContainText('Locked')
})
