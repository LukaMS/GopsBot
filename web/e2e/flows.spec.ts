import { expect, test, type Page } from '@playwright/test'

async function enterBeginnerTable(page: Page) {
  await page.goto('/')
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await page.getByRole('button', { name: /Beginner Still learning/i }).click()
  await page.getByRole('button', { name: 'Play Beginner' }).click()
  await expect(page.getByText('SELF-PLAY BOT')).toBeVisible({ timeout: 20000 })
}

async function waitForNextRound(page: Page, round: number) {
  await expect(page.locator('section.table')).not.toHaveClass(/is-revealing/, { timeout: 8000 })
  await expect(page.locator('.round-marker strong')).toHaveText(String(round).padStart(2, '0'))
}

test('plays from the keyboard and by tapping the selected card again', async ({ page }) => {
  await enterBeginnerTable(page)

  await page.keyboard.press('k')
  await expect(page.getByRole('button', { name: 'Bid K of spades, selected' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText('Select a bid')).toBeVisible()
  await page.keyboard.press('q')
  await page.keyboard.press('Enter')
  await expect(page.locator('.bid-slot.human .card-corner')).toHaveText('Q')
  await page.keyboard.press(' ')
  await waitForNextRound(page, 2)

  // Keys for cards already played do nothing.
  await page.keyboard.press('q')
  await expect(page.getByText('Select a bid')).toBeVisible()

  const ace = page.getByRole('button', { name: /^Bid A of spades/ })
  await ace.click()
  await expect(page.getByText('A selected · tap again to play')).toBeVisible()
  await page.getByRole('button', { name: 'Bid A of spades, selected' }).click()
  await expect(page.locator('.bid-slot.human .card-corner')).toHaveText('A')
  await waitForNextRound(page, 3)
})

test('resumes after a reload and confirms before forfeiting', async ({ page }) => {
  await enterBeginnerTable(page)
  for (const [index, key] of ['3', '9'].entries()) {
    await page.keyboard.press(key)
    await page.keyboard.press('Enter')
    await waitForNextRound(page, index + 2)
  }
  const scores = await page.locator('.score-ribbon strong').allTextContents()

  await page.reload()
  const banner = page.getByRole('region', { name: /Round 3 of 13/ })
  await expect(banner).toContainText(`You ${scores[0]} — ${scores[1]} Bot`)
  await banner.getByRole('button', { name: /Resume match/ }).click()
  await expect(page.locator('.round-marker strong')).toHaveText('03')
  await expect(page.getByRole('img', { name: /^Bot's remaining cards:/ })).not.toHaveAccessibleName(/A, 2, 3, 4, 5, 6, 7, 8, 9, 10, J, Q, K/)
  await expect(page.getByRole('button', { name: /^Bid 3 of spades/ })).toHaveCount(0)

  // Leaving keeps the match; starting a new one asks first.
  await page.getByRole('button', { name: 'Return to home' }).click()
  await expect(banner).toBeVisible()
  await page.getByRole('button', { name: 'Play Beginner' }).click()
  const replace = page.getByRole('alertdialog', { name: 'Start a new match?' })
  await expect(replace).toBeVisible()
  await expect(replace.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(replace).toBeHidden()
  await expect(page.getByRole('button', { name: 'Play Beginner' })).toBeFocused()

  await banner.getByRole('button', { name: 'Forfeit' }).click()
  await page.getByRole('alertdialog', { name: 'Forfeit this match?' }).getByRole('button', { name: 'Forfeit' }).click()
  await expect(banner).toBeHidden()
  await expect(page.locator('.record-grid')).toContainText('Losses1incl. 1 forfeit')
})
