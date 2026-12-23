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

interface FriendEntry { id: string; friend: string; humanScore: number; botScore: number; result: string; by?: string; seed: number; prizes: number[]; bids: [number, number][] }
const friendRecord = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem('gops.player-data.v1') ?? '{}') as { friendMatches: unknown[] }).friendMatches) as Promise<FriendEntry[]>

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
  await expect(ben.getByText('Ana changed the rules. Press Ready again if you’re happy with them.')).toBeVisible()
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
        await expect(page.locator('main.game-shell')).toHaveAttribute('data-rounds-played', String(round))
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
  const hers = (await score(ana)).map(Number)
  expect([...hers].reverse()).toEqual((await score(ben)).map(Number))

  // Both players have it in their records, each from their own side, and a reload doesn't count it twice.
  await ana.reload()
  expect((await score(ana)).map(Number)).toEqual(hers)
  const [[anas], [bens]] = [await friendRecord(ana), await friendRecord(ben)]
  expect(anas).toMatchObject({ friend: 'Ben', humanScore: hers[0], botScore: hers[1], deckSize: 7 })
  expect(bens).toMatchObject({ friend: 'Ana', humanScore: hers[1], botScore: hers[0], id: anas.id, seed: anas.seed, prizes: anas.prizes })
  expect([...anas.prizes].sort()).toEqual([1, 2, 3, 4, 5, 6, 7])
  expect(bens.bids).toEqual(anas.bids.map(([mine, theirs]) => [theirs, mine]))
  expect(anas.bids).toHaveLength(7)
  expect([anas.result, bens.result].sort()).toEqual(hers[0] === hers[1] ? ['draw', 'draw'] : ['bot', 'human'])

  // The coach reviews either player's bids.
  const review = ana.getByRole('region', { name: 'Coach’s review' })
  await review.getByRole('button', { name: 'Review my bids' }).click()
  await expect(review.getByRole('list', { name: 'Your bids by grade' })).toBeVisible({ timeout: 30_000 })
  await expect(review).toContainText('against what Ben had shown so far')
  await review.getByRole('button', { name: 'Ben’s bids' }).click()
  await expect(review.getByRole('list', { name: 'Ben’s bids by grade' })).toBeVisible({ timeout: 30_000 })
  await ana.getByText('Round by round').click()
  await expect(ana.locator('.round-recap thead')).toContainText('Ben')
  await expect(ana.locator('.round-recap tbody td.grade')).toHaveCount(7)
  await expect(ana.locator('.round-recap-note')).toContainText('The grades are for Ben’s bids.')

  // The rematch needs both, keeps the rules, and starts from an empty table.
  await ben.getByRole('button', { name: /^Rematch/ }).click()
  await expect(ben.getByText('Waiting for Ana to accept the rematch.')).toBeVisible()
  await expect(ana.getByText('Ben wants a rematch.')).toBeVisible()
  await expectNoViolations(ana)
  await ana.getByRole('button', { name: /^Rematch/ }).click()
  for (const page of [ana, ben]) {
    await expect(page.locator('main.game-shell')).toHaveAttribute('data-deck-size', '7')
    await expect(page.locator('main.game-shell')).toHaveAttribute('data-rounds-played', String(0))
    await expect(page.getByRole('button', { name: /^Bid .* of spades/ })).toHaveCount(7)
  }
  await bid(ana, 'highest')
  await bid(ben, 'lowest')
  for (const page of [ana, ben]) await expect(page.locator('main.game-shell')).toHaveAttribute('data-rounds-played', String(1))

  await ben.getByRole('button', { name: 'Resign' }).click()
  await ben.getByRole('alertdialog').getByRole('button', { name: 'Resign' }).click()
  await expect(ana.getByRole('heading', { name: /^You beat / })).toBeVisible()
  await expect(ben.getByRole('heading', { name: 'Ana takes it.' })).toBeVisible()
  expect((await friendRecord(ana)).map(({ result, by }) => [result, by])).toEqual([['human', 'resign'], [anas.result, undefined]])
  await ben.getByRole('button', { name: 'Leave' }).click()
  expect(new URL(ben.url()).search).toBe('')
  await expect(ana.getByText('Ben isn’t connected right now.')).toBeVisible()
  const row = ben.getByRole('region', { name: 'Friends' }).getByRole('row', { name: /^Ana/ })
  await expect(row.getByRole('cell').first()).toHaveText('2')
  await expect(row).toContainText('1 cut short')
  await expect(ben.getByRole('heading', { name: '2 matches played.' })).toBeVisible()
  await expect(ben.locator('.record-grid')).toHaveCount(0)
  await expectNoViolations(ben)
  // The name is kept for the next room, and the match left no mark on the bot record.
  await expect(ben.getByLabel('Your name')).toHaveValue('Ben')
  expect(await ben.evaluate(() => (JSON.parse(localStorage.getItem('gops.player-data.v1') ?? '{}') as { matches: unknown[] }).matches)).toEqual([])
})

test('a code typed in small letters joins, and the host can come back to their own room', async ({ browser, isMobile }) => {
  const ana = await visitor(browser, isMobile)
  const { code } = await createRoom(ana, 'Ana')
  await option(ana, /^Open order/).click()
  await ana.getByRole('button', { name: 'Leave' }).click()
  await ana.getByLabel('Or join with a code').fill(code)
  await ana.getByRole('button', { name: 'Join', exact: true }).click()
  await expect(ana.getByRole('heading', { name: 'One seat is free.' })).toBeVisible()
  await expect(option(ana, /^Open order/)).toHaveAttribute('aria-pressed', 'true')

  const ben = await visitor(browser, isMobile)
  await ben.getByLabel('Or join with a code').fill(`${code.slice(0, 3)} ${code.slice(3)}`.toLowerCase())
  await ben.getByLabel('Or join with a code').press('Enter')
  // Ben gave no name, so he goes by his seat.
  await expect(ana.getByRole('heading', { name: 'Player 2 is here.' })).toBeVisible()
  await expect(ben.getByRole('region', { name: 'Rules' })).toContainText('Open order')
})

/** Two players in a 7-card match, both just dealt. */
/**
 * Lets the relay's word on how long a player has been gone run a hundred times as fast in this
 * browser, so that a test needn't wait two minutes. The time itself is the relay's own.
 */
async function hurryRelay(page: Page) {
  await page.context().routeWebSocket(/\/room\//, (socket) => {
    const relay = socket.connectToServer()
    relay.onMessage((data) => {
      const frame = String(data) === 'pong' ? null : (JSON.parse(String(data)) as { kind: string; entry?: { away: number } })
      if (frame?.entry) frame.entry.away *= 100
      socket.send(frame ? JSON.stringify(frame) : data)
    })
  })
}

async function startSprint(browser: Browser, isMobile: boolean, { hurry = false } = {}) {
  const ana = await visitor(browser, isMobile)
  if (hurry) await hurryRelay(ana)
  const { link, code } = await createRoom(ana, 'Ana')
  await option(ana, /^Sprint/).click()
  const ben = await visitor(browser, isMobile, link)
  if (hurry) await hurryRelay(ben)
  await acceptInvitation(ben, 'Ben')
  await expect(ben.getByRole('region', { name: 'Rules' })).toContainText('7 cards')
  await ready(ben)
  await ready(ana)
  for (const page of [ana, ben]) await expect(page.locator('main.game-shell')).toBeVisible()
  return { ana, ben, link, code }
}

const notice = (page: Page) => page.getByRole('complementary', { name: 'Connection' })
const roundShown = async (pages: Page[], round: number) => {
  for (const page of pages) {
    await expect(page.locator('main.game-shell')).toHaveAttribute('data-rounds-played', String(round))
    await expect(page.locator('section.table')).not.toHaveClass(/is-revealing/)
  }
}

test('a reload with a bid on the table keeps the bid, and both finish with the same result', async ({ browser, isMobile }) => {
  const { ana, ben } = await startSprint(browser, isMobile)
  await bid(ana, 'highest')
  await bid(ben, 'lowest')
  await roundShown([ana, ben], 1)

  for (let round = 2; round <= 7; round += 1) {
    // The one who bids first reloads before the other's bid, so before the reveal.
    const [first, second] = round % 2 === 0 ? [ana, ben] : [ben, ana]
    await bid(first, 'highest')
    await expect(second.locator('.rival-has-bid')).toBeVisible()
    if (round <= 3) {
      const before = await first.locator('.hand-status').textContent()
      expect(before).toContain('is locked in')
      await first.reload()
      await expect(first.locator('.hand-status')).toHaveText(before ?? '')
      await expect(first.locator('main.game-shell')).toHaveAttribute('data-rounds-played', String(round - 1))
    }
    if (round === 4) {
      // And once with nothing on the table from the one who reloads.
      await second.reload()
      await expect(second.locator('.rival-has-bid')).toBeVisible()
    }
    await bid(second, 'lowest')
    if (round < 7) await roundShown([ana, ben], round)
  }
  const score = async (page: Page) => {
    await expect(page.locator('.final-score')).toBeVisible()
    return page.locator('.final-score strong').allTextContents()
  }
  const result = await score(ana)
  expect([...result].reverse()).toEqual(await score(ben))
  // The result outlives a reload too.
  await ana.reload()
  expect(await score(ana)).toEqual(result)
})

test('a closed page shows the friend a banner, and the match waits for its player', async ({ browser, isMobile }) => {
  const { ana, ben, code } = await startSprint(browser, isMobile)
  await bid(ana, 'highest')
  await bid(ben, 'lowest')
  await roundShown([ana, ben], 1)
  await bid(ben, 'highest')
  await expect(ana.locator('.rival-has-bid')).toBeVisible()

  const context = ben.context()
  await ben.close()
  await expect(notice(ana)).toContainText('Ben disconnected. The match is paused until they’re back.')
  await expect(ana.getByRole('button', { name: /^Bid .* of spades/ }).first()).toBeDisabled()
  await expect(ana.getByRole('button', { name: 'Claim the win' })).toHaveCount(0)
  await expectNoViolations(ana)

  // Ben opens the game again, without the link.
  const back = await context.newPage()
  await back.goto('/')
  await expect(back.getByRole('heading', { name: /^Round 2 of 7: you \d+, Ana \d+$/ })).toBeVisible()
  await expect(back.getByText(`Room ${code}`)).toBeVisible()
  await expectNoViolations(back)
  await back.getByRole('button', { name: /^Rejoin match/ }).click()
  await expect(back.locator('.hand-status')).toContainText('is locked in')
  await expect(notice(ana)).toHaveCount(0)
  await bid(ana, 'lowest')
  await roundShown([ana, back], 2)
})

/** Plays a round, closes Ben's page, and puts Ana's clock forward until her page offers her the win. */
async function leaveAndOffer(ana: Page, ben: Page) {
  await bid(ana, 'highest')
  await bid(ben, 'lowest')
  await roundShown([ana, ben], 1)
  await ana.clock.install()
  await ben.close()
  await expect(async () => {
    await ana.clock.runFor(2_000)
    await expect(notice(ana)).toBeVisible({ timeout: 500 })
  }).toPass()
  await ana.clock.runFor(122_000)
  await expect(notice(ana)).toContainText('You can claim the win, or keep waiting.')
}

test('a browser whose clock was put forward can’t claim the win: the relay knows better', async ({ browser, isMobile }) => {
  const { ana, ben, link } = await startSprint(browser, isMobile)
  const context = ben.context()
  await leaveAndOffer(ana, ben)
  await ana.getByRole('button', { name: 'Claim the win' }).click()
  await expect(notice(ana)).toContainText('The match is paused until they’re back.')

  // Ben finds the match as he left it, with the claim in the room's log, and it goes on.
  const back = await context.newPage()
  await back.goto(link)
  await expect(back.locator('main.game-shell')).toBeVisible()
  await expect(notice(ana)).toHaveCount(0)
  await bid(back, 'lowest')
  await expect(ana.locator('.rival-has-bid')).toBeVisible()
  await expect(ana.locator('.final-score')).toHaveCount(0)
})

test('two minutes after the friend has gone, the win can be claimed', async ({ browser, isMobile }) => {
  const { ana, ben, link } = await startSprint(browser, isMobile, { hurry: true })
  const context = ben.context()
  await leaveAndOffer(ana, ben)
  await expectNoViolations(ana)
  // Two seconds of the relay's time are more than the two minutes, at a hundred times the speed.
  await ana.waitForTimeout(2_000)
  await ana.getByRole('button', { name: 'Claim the win' }).click()
  await expect(ana.getByRole('heading', { name: /^You beat / })).toBeVisible()

  const back = await context.newPage()
  await back.goto(link)
  await expect(back.getByText('You were gone for two minutes, and Ana claimed the win in round 2.')).toBeVisible()
  await back.getByRole('button', { name: 'Leave' }).click()
  await expect(back.getByRole('button', { name: /^Rejoin match/ })).toHaveCount(0)
})

test('without a network the match says so, waits, and goes on by itself', async ({ browser, browserName, isMobile }) => {
  test.skip(browserName === 'webkit', 'Playwright’s offline mode doesn’t cut WebSockets in WebKit')
  const { ana, ben } = await startSprint(browser, isMobile)
  await ana.context().setOffline(true)
  await cutConnection(ana)
  await expect(notice(ana)).toContainText('You’re offline. Reconnecting automatically.')
  await expect(notice(ben)).toContainText('Ana disconnected.')
  await expectNoViolations(ana)

  // The home screen, and the bots with it, is still there; the match is too.
  await notice(ana).getByRole('button', { name: 'Back to home' }).click()
  await expect(ana.getByRole('heading', { name: /^Round 1 of 7/ })).toBeVisible()
  await ana.getByRole('button', { name: /^Rejoin match/ }).click()
  await expect(ana.getByRole('heading', { name: 'No connection.' })).toBeVisible({ timeout: 10_000 })
  await ana.context().setOffline(false)
  await expect(ana.locator('main.game-shell')).toBeVisible({ timeout: 20_000 })
  await expect(notice(ben)).toHaveCount(0)
  await bid(ana, 'highest')
  await bid(ben, 'lowest')
  await roundShown([ana, ben], 1)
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
