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

test('a first visit precaches only the standard models; a variant folder is cached when first used', async ({ page, context }) => {
  await page.goto('/')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await page.reload()
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)

  const cachedUrls = () =>
    page.evaluate(async () => {
      const urls: string[] = []
      for (const name of await caches.keys()) for (const request of await (await caches.open(name)).keys()) urls.push(new URL(request.url).pathname)
      return urls
    })
  const models = (urls: string[]) => urls.filter((url) => url.includes('/models/'))

  // Only the standard 13-card tiers are in the offline copy so far.
  const before = models(await cachedUrls())
  expect(before.length).toBeGreaterThan(0)
  expect(before.filter((url) => /\/models\/[^/]+\//.test(url))).toEqual([])

  // Choosing the 9-card game loads its manifest; the worker then keeps the whole folder.
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await page.getByRole('button', { name: /^Quick 9 cards/ }).click()
  await page.getByRole('button', { name: /Expert/ }).first().click()
  const folder = /\/models\/quick9\//
  const files = (await page.evaluate(async () => (await (await fetch('models/quick9/manifest.json')).json()).models.map((m: { file: string }) => m.file))) as string[]
  expect(files.length).toBe(4)
  await expect.poll(async () => (await cachedUrls()).filter((url) => folder.test(url)).length, { timeout: 15000 }).toBe(files.length + 1)

  // And it works offline.
  await context.setOffline(true)
  const statuses = await page.evaluate(
    async (names) => Promise.all(['manifest.json', ...names].map(async (name) => (await fetch(`models/quick9/${name}`)).status)),
    files,
  )
  expect(statuses.every((status) => status === 200)).toBe(true)
  // A folder never visited isn't there.
  const missing = await page.evaluate(() => fetch('models/quick7/manifest.json').then((r) => r.status, () => 0))
  expect(missing).not.toBe(200)
})

test('the web manifest is linked and complete', async ({ page, request }) => {
  await page.goto('/')
  const href = await page.locator('link[rel="manifest"]').getAttribute('href')
  const manifest = await (await request.get(href!)).json()
  expect(manifest.display).toBe('standalone')
  expect(manifest.icons.map((icon: { sizes: string }) => icon.sizes)).toContain('512x512')
})
