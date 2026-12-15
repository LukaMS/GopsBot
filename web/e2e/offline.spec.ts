import { expect, test } from '@playwright/test'

// The other specs block service workers so their request interception keeps working;
// this one needs the real worker.
test.use({ serviceWorkers: 'allow' })

test('the app reopens offline once it has been visited', async ({ page, context }) => {
  await page.goto('/')
  // `ready` resolves once the worker is active, which is after it precached everything.
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  // The first visit isn't controlled until a reload; make sure the next load is.
  await page.reload()
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)

  await context.setOffline(true)
  // A challenge link is still the same app.
  await page.goto('/?seed=123&tier=casual')
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await expect(page.getByRole('link', { name: 'Choose your rival' })).toBeVisible()

  // The bot models are part of the offline copy too.
  const status = await page.evaluate(async () => (await fetch('models/manifest.json')).status)
  expect(status).toBe(200)
})

test('the web manifest is linked and complete', async ({ page, request }) => {
  await page.goto('/')
  const href = await page.locator('link[rel="manifest"]').getAttribute('href')
  const manifest = await (await request.get(href!)).json()
  expect(manifest.display).toBe('standalone')
  expect(manifest.icons.map((icon: { sizes: string }) => icon.sizes)).toContain('512x512')
})
