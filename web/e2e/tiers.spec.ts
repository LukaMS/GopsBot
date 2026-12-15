import { expect, test, type Page } from '@playwright/test'

// Plan 2.3: every tier is a different engine. The worker reports which one picked each bid.

async function enter(page: Page, tier: string) {
  await page.goto('/')
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await page.getByRole('button', { name: new RegExp(tier) }).first().click()
  await page.getByRole('button', { name: `Play ${tier}` }).click()
  await expect(page.locator('.bot-zone .rival-name')).toBeVisible({ timeout: 30000 })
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

for (const tier of ['Casual', 'Skilled']) {
  test(`${tier} plays by its policy network`, async ({ page }) => {
    await enter(page, tier)
    // The coach's hint is offered on Beginner and Casual only (plan 6.1).
    await expect(page.getByRole('button', { name: 'Hint', exact: true })).toHaveCount(tier === 'Casual' ? 1 : 0)
    for (let round = 1; round <= 2; round += 1) {
      await playRound(page, round)
      await expect(page.locator('main.game-shell')).toHaveAttribute('data-bot-engine', 'policy')
    }
  })
}

test('Expert plays a full match by search with exploitation', async ({ page }) => {
  test.setTimeout(90_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await enter(page, 'Expert')
  const shell = page.locator('main.game-shell')
  for (let round = 1; round <= 13; round += 1) {
    await playRound(page, round)
    await expect(shell).toHaveAttribute('data-bot-engine', 'exploit')
  }
  await expect(page.getByText(/Match complete/)).toBeVisible({ timeout: 10000 })
  expect(errors).toEqual([])
})
