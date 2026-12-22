import { createRequire } from 'node:module'
import { expect, test, type Browser, type Page } from '@playwright/test'

// Plans P7.3 and P7.4: a friend match between separate browsers, from making the room to the
// rematch, through a real relay on this computer (`wrangler dev`, started by playwright.config.ts).

test.describe.configure({ timeout: 90_000 })

const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js')

async function expectNoViolations(page: Page) {
  // Let colour transitions finish; axe reads them mid-flight otherwise.
  await page.waitForTimeout(500)
  await page.addScriptTag({ path: axePath })
  const violations = await page.evaluate(async () => {
    const { axe } = window as unknown as { axe: { run: (context: Document, options: object) => Promise<{ violations: Array<{ id: string; nodes: Array<{ target: unknown[] }> }> }> } }
    const results = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })
    return results.violations.flatMap(({ id, nodes }) => nodes.map(({ target }) => `${id}: ${target.join(' ')}`))
  })
  expect(violations).toEqual([])
}

/** A browser of its own: no storage, locks or channels shared with the others. */
async function visitor(browser: Browser, isMobile: boolean, address = '/') {
  const context = await browser.newContext({ viewport: isMobile ? { width: 390, height: 844 } : { width: 1366, height: 860 } })
  await context.addInitScript(() => {
    if (localStorage.getItem('gops.player-data.v1') === null) {
      localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, tutorialSeen: true, coachSeen: true, settings: { revealSpeed: 'fast' }, matches: [] }))
    }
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
  await page.goto(address)
  return page
}

/** Makes a room from the home screen and gives the link its host would send. */
async function createRoom(page: Page, name: string) {
  await page.getByLabel('Your name').fill(name)
  await page.getByRole('button', { name: /^Create a room/ }).click()
  await expect(page.getByRole('heading', { name: 'One seat is free.' })).toBeVisible()
  const link = await page.getByRole('textbox', { name: 'Room link' }).inputValue()
  expect(link).toMatch(/\/\?room=[A-HJ-NP-Z2-9]{6}$/)
  expect(page.url()).toBe(link)
  return { link, code: link.slice(-6) }
}

async function acceptInvitation(page: Page, name: string) {
  await expect(page.getByRole('heading', { name: 'A seat is waiting for you.' })).toBeVisible()
  await page.getByLabel('Your name').fill(name)
  await page.getByRole('button', { name: /^Join the room/ }).click()
}

const ready = (page: Page) => page.getByRole('button', { name: 'Ready' }).click()
const option = (page: Page, name: RegExp) => page.getByRole('region', { name: 'Rules' }).getByRole('button', { name })
const cutConnection = (page: Page) => page.evaluate(() => (window as unknown as { sockets: WebSocket[] }).sockets.at(-1)?.close())
const connections = (page: Page) => page.evaluate(() => (window as unknown as { sockets: WebSocket[] }).sockets.length)

async function bid(page: Page, card: 'lowest' | 'highest') {
  const hand = page.getByRole('button', { name: /^Bid .* of spades/ })
  await (card === 'lowest' ? hand.first() : hand.last()).click()
  await page.getByRole('button', { name: /^Play / }).click()
}

test('a room from its link to the rematch, across a lost connection', async ({ browser, isMobile }) => {
  const ana = await visitor(browser, isMobile)
  const { link } = await createRoom(ana, 'Ana')
  await expectNoViolations(ana)

  // The link takes no seat and starts nothing until Ben says so.
  const ben = await visitor(browser, isMobile, link)
  await expect(ben.getByRole('heading', { name: 'A seat is waiting for you.' })).toBeVisible()
  await expectNoViolations(ben)
  expect(await connections(ben)).toBe(0)
  await acceptInvitation(ben, 'Ben')
  await expect(ana.getByRole('heading', { name: 'Ben is here.' })).toBeVisible()
  await expect(ben.getByRole('heading', { name: 'Ana is hosting.' })).toBeVisible()

  const cat = await visitor(browser, isMobile, link)
  await acceptInvitation(cat, 'Cat')
  await expect(cat.getByRole('heading', { name: 'This room is full.' })).toBeVisible()
  await cat.getByRole('button', { name: 'Back to home' }).click()
  expect(new URL(cat.url()).search).toBe('')

  // Ben sees Ana's picks as she makes them, and a change after his "Ready" asks him again.
  const rules = ben.getByRole('region', { name: 'Rules' })
  await expect(rules).toContainText('13 cards')
  await ready(ben)
  await expect(ana.getByText('Ben is ready.')).toBeVisible()
  await option(ana, /^Sprint/).click()
  await expect(rules).toContainText('7 cards')
  await expect(ben.getByText('Ana changed the rules. Press Ready again if they suit you.')).toBeVisible()
  await ready(ana)
  await expect(ben.getByText('Ana', { exact: true }).locator('xpath=ancestor::li')).toContainText('Ready')
  await expectNoViolations(ana)
  await expectNoViolations(ben)
  await ready(ben)

  for (const [page, friend] of [[ana, 'Ben'], [ben, 'Ana']] as const) {
    await expect(page.locator('main.game-shell')).toHaveAttribute('data-deck-size', '7')
    await expect(page.locator('.rival-name')).toHaveText(friend)
  }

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

  // The rematch needs both, keeps the rules, and starts from an empty table.
  await ben.getByRole('button', { name: /^Rematch/ }).click()
  await expect(ben.getByText('Waiting for Ana to accept the rematch.')).toBeVisible()
  await expect(ana.getByText('Ben wants a rematch.')).toBeVisible()
  await expectNoViolations(ana)
  await ana.getByRole('button', { name: /^Rematch/ }).click()
  for (const page of [ana, ben]) {
    await expect(page.locator('main.game-shell')).toHaveAttribute('data-deck-size', '7')
    await expect(page.locator('.history-list li')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Bid .* of spades/ })).toHaveCount(7)
  }
  await bid(ana, 'highest')
  await bid(ben, 'lowest')
  for (const page of [ana, ben]) await expect(page.locator('.history-list li')).toHaveCount(1)

  await ben.getByRole('button', { name: 'Resign' }).click()
  await ben.getByRole('alertdialog').getByRole('button', { name: 'Resign' }).click()
  await expect(ana.getByRole('heading', { name: 'You take it.' })).toBeVisible()
  await expect(ben.getByRole('heading', { name: 'Ana takes it.' })).toBeVisible()
  await ben.getByRole('button', { name: 'Leave' }).click()
  expect(new URL(ben.url()).search).toBe('')
  await expect(ana.getByText('Ben isn’t connected right now.')).toBeVisible()
  // The name is kept for the next room, and the match left no mark on the bot record.
  await expect(ben.getByLabel('Your name')).toHaveValue('Ben')
  expect(await ben.evaluate(() => (JSON.parse(localStorage.getItem('gops.player-data.v1') ?? '{}') as { matches: unknown[] }).matches)).toEqual([])
})

test('a code typed in small letters joins, and the host can come back to their own room', async ({ browser, isMobile }) => {
  const ana = await visitor(browser, isMobile)
  const { code } = await createRoom(ana, 'Ana')
  await option(ana, /^Open hand/).click()
  await ana.getByRole('button', { name: 'Leave' }).click()
  await ana.getByLabel('Or join with a code').fill(code)
  await ana.getByRole('button', { name: 'Join', exact: true }).click()
  await expect(ana.getByRole('heading', { name: 'One seat is free.' })).toBeVisible()
  await expect(option(ana, /^Open hand/)).toHaveAttribute('aria-pressed', 'true')

  const ben = await visitor(browser, isMobile)
  await ben.getByLabel('Or join with a code').fill(`${code.slice(0, 3)} ${code.slice(3)}`.toLowerCase())
  await ben.getByLabel('Or join with a code').press('Enter')
  // Ben gave no name, so he goes by his seat.
  await expect(ana.getByRole('heading', { name: 'Player 2 is here.' })).toBeVisible()
  await expect(ben.getByRole('region', { name: 'Rules' })).toContainText('Open hand')
})

test('a wrong code says what is wrong with it', async ({ browser, isMobile }) => {
  const page = await visitor(browser, isMobile, '/?room=A-1')
  await expect(page.getByRole('heading', { name: 'That isn’t a room code.' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to home' }).click()
  expect(new URL(page.url()).search).toBe('')

  await page.getByLabel('Or join with a code').fill('K0MW3P')
  await page.getByRole('button', { name: 'Join', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('never 0, O, 1 or I')
  await expectNoViolations(page)

  // A code that could be right, but that nobody made. Asking for it must not make the room.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.getByLabel('Or join with a code').fill(isMobile ? 'ZZZZZ2' : 'ZZZZZ3')
    await page.getByRole('button', { name: 'Join', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'There’s no such room.' })).toBeVisible()
    await page.getByRole('button', { name: 'Back to home' }).click()
  }
})
