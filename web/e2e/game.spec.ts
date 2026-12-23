import { expect, test } from '@playwright/test'

test('a player can enter the table and complete a full match', async ({ page }) => {
  // Each round now reveals in two beats (about 1.8 s), so a full match needs more than the default budget.
  test.setTimeout(90_000)
  await page.goto('/')
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await expect(page.getByRole('heading', { name: /nothing left to chance/i })).toBeVisible()
  await page.getByRole('button', { name: /Beginner Pip/i }).click()
  await page.getByRole('button', { name: 'Play Beginner' }).click()
  // Surface a load error if one appears instead of timing out silently.
  try {
    await expect(page.locator('.bot-zone .rival-name')).toBeVisible({ timeout: 50000 })
  } catch (cause) {
    const modelError = await page.getByRole('alert').textContent().catch(() => null)
    if (modelError) throw new Error(`The bot failed to load: ${modelError}`)
    throw cause
  }

  // The helpers are off until the player asks for them: the rival's cards, and the state of every prize.
  const botHand = page.getByRole('img', { name: /^Pip's remaining cards:/ })
  await expect(botHand).toHaveCount(0)
  await expect(page.getByRole('list', { name: 'Prize cards' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByText('Table helpers').click()
  await page.keyboard.press('Escape')
  await expect(botHand).toHaveAccessibleName("Pip's remaining cards: A, 2, 3, 4, 5, 6, 7, 8, 9, 10, J, Q, K")
  await expect(page.getByRole('list', { name: 'Prize cards' }).getByRole('listitem')).toHaveCount(13)

  const table = page.locator('section.table')
  for (let round = 1; round <= 13; round += 1) {
    const card = page.getByRole('button', { name: /^Bid .* of spades/ }).first()
    await card.click()
    await page.getByRole('button', { name: /^Play / }).click()

    if (round === 1) {
      // Both bids flip face up over the prize, then the round settles into the ledger.
      await expect(table.locator('.bid-slot')).toHaveCount(2)
      await expect(botHand).not.toHaveAccessibleName(/A, 2, 3, 4, 5, 6, 7, 8, 9, 10, J, Q, K/)
      await expect(page.locator('.history-list li')).toHaveCount(1, { timeout: 5000 })
      await expect(page.locator('.history-list li').first().locator('.ledger-prize')).not.toBeEmpty()
    } else if (round < 13 && round % 2 === 0) {
      // Tapping the table skips the rest of the reveal.
      await expect(table).toHaveClass(/is-revealing/)
      await table.click({ position: { x: 12, y: 12 } })
    }

    if (round < 13) {
      await expect(table).not.toHaveClass(/is-revealing/, { timeout: 5000 })
      await expect(page.locator('.round-marker strong')).toHaveText(String(round + 1))
    }
    if (round === 12) {
      const latency = await page.locator('main.game-shell').getAttribute('data-last-inference-ms')
      expect(Number(latency)).toBeLessThan(100)
      await expect(page.locator('main.game-shell')).toHaveAttribute('data-bot-engine', 'persona')
    }
  }
  await expect(page.getByText(/Match complete/)).toBeVisible({ timeout: 10000 })
  await expect(page.getByRole('button', { name: /Play again/i })).toBeVisible()

  // The bot stays loaded between matches: a rematch downloads nothing.
  const requests: string[] = []
  page.on('request', (request) => {
    if (/\/models\//.test(request.url())) requests.push(request.url())
  })
  await page.getByRole('button', { name: /Play again/i }).click()
  await expect(page.locator('.bot-zone .rival-name')).toBeVisible({ timeout: 10000 })
  await expect(page.locator('.round-marker strong')).toHaveText('1')
  expect(requests).toEqual([])
})
