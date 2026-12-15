import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

// The release value network for depth-1 search (plan 2.1), without the Expert's exploitation. Plain
// search isn't a shipped tier (the Expert adds exploitation on top, plan 2.3), so this test swaps it
// in as Expert by rewriting the catalogue in the browser.
const searchModel = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../training/releases/value-deck13-i120.gmlp'))
const searchSha256 = createHash('sha256').update(searchModel).digest('hex')

test('a search bot plays a full match in the browser', async ({ page }) => {
  test.setTimeout(90_000)
  await page.route('**/models/manifest.json', async (route) => {
    const manifest = await (await route.fetch()).json()
    manifest.models = manifest.models.map((entry: { difficulty: string }) =>
      entry.difficulty === 'expert'
        ? { ...entry, file: 'search-e2e.gmlp', sha256: searchSha256, observationVersion: 2, observationSize: 60, modelVersion: 'search-e2e' }
        : entry,
    )
    await route.fulfill({ json: manifest })
  })
  await page.route('**/models/search-e2e.gmlp', (route) =>
    route.fulfill({ body: searchModel, contentType: 'application/octet-stream' }),
  )

  await page.goto('/')
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await page.getByRole('button', { name: /Expert/ }).first().click()
  await page.getByRole('button', { name: 'Play Expert' }).click()
  await expect(page.locator('.bot-zone .rival-name')).toBeVisible({ timeout: 30000 })

  const table = page.locator('section.table')
  const latencies: number[] = []
  for (let round = 1; round <= 13; round += 1) {
    await page.getByRole('button', { name: /^Bid .* of spades/ }).first().click()
    await page.getByRole('button', { name: /^Play / }).click()
    await expect(page.locator('.history-list li')).toHaveCount(round, { timeout: 10000 })
    const shell = page.locator('main.game-shell')
    await expect(shell).toHaveAttribute('data-bot-engine', 'search')
    latencies.push(Number(await shell.getAttribute('data-last-inference-ms')))
    if (round < 13) {
      await table.click({ position: { x: 12, y: 12 } })
      await expect(table).not.toHaveClass(/is-revealing/, { timeout: 5000 })
    }
  }
  await expect(page.getByText(/Match complete/)).toBeVisible({ timeout: 10000 })
  // Every bid came from the worker; the timings are informational (wall-clock asserts are flaky).
  expect(latencies.every((ms) => Number.isFinite(ms) && ms >= 0)).toBe(true)
  test.info().annotations.push({ type: 'search latency ms by round', description: latencies.map((ms) => ms.toFixed(0)).join(', ') })
})
