import { expect, test, type Browser, type Page } from '@playwright/test'

// Plan P7.3: a friend match between two separate browsers, through a real relay on this computer
// (`wrangler dev`, started by playwright.config.ts).

test.describe.configure({ timeout: 90_000 })

const newCode = () => Array.from({ length: 6 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)]).join('')

/** A browser of its own: no storage, locks or channels shared with the others. */
async function visitor(browser: Browser, isMobile: boolean, query: string) {
  const context = await browser.newContext({ viewport: isMobile ? { width: 390, height: 844 } : { width: 1366, height: 860 } })
  await context.addInitScript(() => {
    localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, tutorialSeen: true, coachSeen: true, settings: { revealSpeed: 'fast' }, matches: [] }))
    // Keeps the page's sockets, so a test can cut its connection.
    const sockets: WebSocket[] = []
    Object.assign(window, { sockets })
    window.WebSocket = class extends WebSocket {
      constructor(...args: ConstructorParameters<typeof WebSocket>) {
        super(...args)
        sockets.push(this)
      }
    }
  })
  const page = await context.newPage()
  await page.goto(`/?${query}`)
  return page
}

const cutConnection = (page: Page) => page.evaluate(() => (window as unknown as { sockets: WebSocket[] }).sockets.at(-1)?.close())
const connections = (page: Page) => page.evaluate(() => (window as unknown as { sockets: WebSocket[] }).sockets.length)

async function bid(page: Page, card: 'lowest' | 'highest') {
  const hand = page.getByRole('button', { name: /^Bid .* of spades/ })
  await (card === 'lowest' ? hand.first() : hand.last()).click()
  await page.getByRole('button', { name: /^Play / }).click()
}

test('two browsers play a match through the relay, across a lost connection', async ({ browser, isMobile }) => {
  const room = newCode()
  const ana = await visitor(browser, isMobile, `room=${room}&name=Ana&cards=7`)
  await expect(ana.getByRole('heading', { name: 'One seat is free.' })).toBeVisible()
  await expect(ana.getByText(`/?room=${room}`)).toBeVisible()
  // A typed code may be in small letters.
  const ben = await visitor(browser, isMobile, `room=${room.toLowerCase()}&name=Ben`)
  for (const [page, friend] of [[ana, 'Ben'], [ben, 'Ana']] as const) {
    await expect(page.locator('main.game-shell')).toHaveAttribute('data-deck-size', '7')
    await expect(page.locator('.rival-name')).toHaveText(friend)
  }

  const cat = await visitor(browser, isMobile, `room=${room}`)
  await expect(cat.getByRole('heading', { name: 'This room is full.' })).toBeVisible()

  for (let round = 1; round <= 7; round += 1) {
    const [first, second, firstName] = round % 2 === 1 ? [ana, ben, 'Ana'] as const : [ben, ana, 'Ben'] as const
    if (round === 3) await cutConnection(second)
    await bid(first, 'highest')
    await expect(second.locator('.bid-reveal')).toHaveText(`${firstName} has bid. Choose your card.`)
    if (round === 5) await cutConnection(second)
    await bid(second, round % 3 === 0 ? 'highest' : 'lowest')
    if (round < 7) {
      for (const page of [ana, ben]) {
        await expect(page.locator('.history-list li')).toHaveCount(round)
        await expect(page.locator('section.table')).not.toHaveClass(/is-revealing/)
      }
    }
  }
  // Ben was cut off twice, while waiting and just before bidding.
  expect(await connections(ben)).toBe(3)

  const score = async (page: Page) => {
    await expect(page.locator('.final-score')).toBeVisible()
    return page.locator('.final-score strong').allTextContents()
  }
  expect((await score(ana)).reverse()).toEqual(await score(ben))
})

test('a mistyped code is named, and home leaves the room’s address', async ({ browser, isMobile }) => {
  const page = await visitor(browser, isMobile, 'room=A-1')
  await expect(page.getByRole('heading', { name: 'That isn’t a room code.' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to home' }).click()
  expect(new URL(page.url()).search).toBe('')
})
