import { createServer, type Server } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { extname, join } from 'node:path'
import { expect, test } from '@playwright/test'

// What a visitor needs when things aren't as usual (plan P8.4).

test('a crash leaves a way back, and the saved data stays', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByText('1 · 11 · 12 · 13').click()
  await page.addInitScript(() => {
    if (sessionStorage.getItem('fixed')) return
    window.matchMedia = () => { throw new Error('broken on purpose') }
  })
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Something went wrong.' })).toBeVisible()
  await page.evaluate(() => sessionStorage.setItem('fixed', 'yes'))
  await page.getByRole('button', { name: 'Go to the home page' }).click()
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('radio', { name: '1 · 11 · 12 · 13' })).toBeChecked()
})

test('the crash page can erase damaged data', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => localStorage.setItem('gops.player-data.v1', '{"damaged"'))
  await page.addInitScript(() => {
    if (localStorage.getItem('gops.player-data.v1')) window.matchMedia = () => { throw new Error('broken on purpose') }
  })
  await page.reload()
  await page.getByText('Still not working?').click()
  await page.getByRole('button', { name: 'Erase everything and start again' }).click()
  await expect(page.getByRole('link', { name: 'Rivals' })).toBeVisible()
})

test('the page says what it keeps, and links to the licences', async ({ page, request }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'About and privacy' }).click()
  const about = page.getByRole('dialog', { name: 'About and privacy' })
  await expect(about).toContainText('no accounts, cookies, ads or trackers')
  const licenses = await request.get((await about.getByRole('link', { name: 'Licences' }).getAttribute('href'))!)
  expect(licenses.ok()).toBe(true)
  const text = await licenses.text()
  for (const name of ['react-dom', 'Manrope', 'Bricolage']) expect(text).toContain(name)
  // The dialog keeps its word: nothing but this device's storage is used.
  expect(await page.context().cookies()).toEqual([])
})

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false })
  test('the page says that it needs it', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'GOPS needs JavaScript' })).toBeVisible()
  })
})

test.describe('a new version', () => {
  test.use({ serviceWorkers: 'allow' })
  let server: Server
  let release = 1

  // The site as built, with a service worker that changes when `release` does.
  test.beforeEach(async () => {
    release = 1
    const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json' }
    server = createServer((request, response) => {
      const path = new URL(request.url!, 'http://site').pathname
      const file = join('dist', path === '/' ? 'index.html' : decodeURIComponent(path))
      if (!existsSync(file)) return void response.writeHead(404).end()
      const body = readFileSync(file)
      response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' })
      response.end(path === '/sw.js' ? body.toString('utf8').replace(/const CACHE = '[^']*'/, `const CACHE = 'gops-release-${release}'`) : body)
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  })
  test.afterEach(() => new Promise<void>((done) => {
    server.closeAllConnections()
    server.close(() => done())
  }))

  test('is offered on the home page, and waits until the player takes it', async ({ page }) => {
    const caches_ = () => page.evaluate(() => caches.keys())
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`)
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    await page.reload()
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
    const notice = page.getByRole('status', { name: 'Update' })
    await expect(notice).toHaveCount(0)

    release = 2
    await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())!.update() })
    await expect(notice).toContainText('A new version is ready.')
    expect(await caches_()).toContain('gops-release-1')
    await notice.getByRole('button', { name: 'Later' }).click()
    await expect(notice).toHaveCount(0)

    // It is offered again on the next visit.
    await page.reload()
    await Promise.all([page.waitForEvent('load'), notice.getByRole('button', { name: 'Reload' }).click()])
    await expect.poll(caches_).toEqual(['gops-release-2'])
    await expect(page.getByRole('link', { name: 'Rivals' })).toBeVisible()
    await expect(notice).toHaveCount(0)
  })
})
