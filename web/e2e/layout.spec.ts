import { readFileSync } from 'node:fs'
import { expect, test, type Browser, type Page } from '@playwright/test'

/**
 * Every screen at the sizes people have (plans P8.1 and P8.2): small and large phones with the browser's bars
 * on the screen, phones held sideways, a tablet and laptops. Each is measured rather than compared
 * with a picture, so a failure says what is wrong: a page that scrolls sideways, a control that is cut
 * off or lies over another, a touch target or text that is too small, or a table that doesn't fit.
 */
const PHONES = [[320, 568], [360, 560], [375, 553], [390, 664], [430, 932], [667, 331], [844, 340]] as const
const LARGER = [[768, 1024], [1024, 768], [1366, 650], [1920, 1080]] as const

const PLAYER = 'gops.player-data.v1'
const MATCH = 'gops.match-in-progress.v1'
const player = (extra: object = {}) => ({ schemaVersion: 1, tutorialSeen: true, coachSeen: true, settings: { revealSpeed: 'fast' }, matches: [], ...extra })
const saved = (bids: number[][], extra: object = {}) => ({ schemaVersion: 1, savedAt: '2026-12-22T00:00:00.000Z', difficulty: 'beginner', modelVersion: 'v2', seed: 42, bids, ...extra })
// A win, a loss and two ties, so that the pot is carried.
const FOUR_ROUNDS = [[9, 2], [2, 9], [5, 5], [6, 6]]
// Every part of the record: all five rivals, a friend with a long name, habits and achievements.
const TWELVE_ROUNDS = [[9, 2], [2, 9], [5, 5], [13, 11], [12, 12], [1, 3], [3, 1], [4, 4], [6, 7], [7, 6], [8, 8], [10, 10]]
const TIERS = ['beginner', 'casual', 'skilled', 'expert', 'adaptive']
const RECORD = player({
  matches: Array.from({ length: 14 }, (_, index) => ({
    id: `m${index}`, playedAt: `2026-12-${String(20 - index).padStart(2, '0')}T10:00:00.000Z`, difficulty: TIERS[index % 5], modelVersion: 'v2',
    humanScore: index % 3 ? 52 : 38, botScore: index % 3 ? 39 : 53, result: index % 3 ? 'human' : 'bot', seed: 42 + index, bids: [...TWELVE_ROUNDS, [11, 13]],
  })),
  friendMatches: [{ id: 'a', playedAt: '2026-12-20T10:00:00.000Z', friend: 'Bartholomew Wins', humanScore: 20, botScore: 8, result: 'human', deckSize: 7, seed: 1 }],
})

test.describe.configure({ timeout: 120_000 })

/** Runs in the page. Everything it returns is a fault. */
function measure({ touch, table }: { touch: boolean; table: boolean }): string[] {
  const faults: string[] = []
  const { clientWidth: width, scrollWidth, scrollHeight } = document.documentElement
  const height = window.innerHeight
  const visible = (element: Element) => {
    const box = element.getBoundingClientRect()
    return element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && box.width > 1 && box.height > 1
  }
  const name = (element: Element) => `${element.tagName.toLowerCase()}.${element.classList[0] ?? ''} “${(element.getAttribute('aria-label') ?? element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)}”`
  if (scrollWidth > width + 1) faults.push(`the page is ${scrollWidth} px wide on a ${width} px screen`)

  const scope = document.querySelector('[role=dialog], [role=alertdialog]') ?? document.body
  const stuck = (element: Element) => { for (let at: Element | null = element; at; at = at.parentElement) if (getComputedStyle(at).position === 'sticky') return true; return false }
  const controls = [...scope.querySelectorAll('button, a[href], input:not([type=radio]):not([type=checkbox]), summary')].filter(visible)
  controls.forEach((control, index) => {
    const box = control.getBoundingClientRect()
    if (box.left < -1 || box.right > width + 1) faults.push(`${name(control)} runs from ${Math.round(box.left)} to ${Math.round(box.right)} on a ${width} px screen`)
    if (control instanceof HTMLButtonElement && control.scrollWidth > control.clientWidth + 2) faults.push(`${name(control)} is too narrow for its text`)
    // Cards are as wide as thirteen of them can be. Links inside a sentence follow its line height.
    if (touch && !control.matches('.playing-card, p a') && (box.height < 43.5 || box.width < 40)) faults.push(`${name(control)} is only ${Math.round(box.width)} × ${Math.round(box.height)} px to touch`)
    for (const other of controls.slice(index + 1)) {
      // A bar that stays on the screen lies over what scrolls beneath it.
      if (control.contains(other) || other.contains(control) || stuck(control) !== stuck(other)) continue
      const next = other.getBoundingClientRect()
      if (Math.min(box.right, next.right) - Math.max(box.left, next.left) > 2 && Math.min(box.bottom, next.bottom) - Math.max(box.top, next.top) > 2) faults.push(`${name(control)} lies over ${name(other)}`)
    }
  })

  const texts = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
  while (texts.nextNode()) {
    const element = texts.currentNode.parentElement
    if (!element || !texts.currentNode.textContent?.trim() || element.closest('.sr-only') || !visible(element)) continue
    const size = parseFloat(getComputedStyle(element).fontSize)
    if (touch && size < 11.2 && !element.closest('[aria-hidden=true]')) faults.push(`${name(element)} is ${size.toFixed(1)} px text`)
  }

  if (table) {
    if (scrollHeight > height + 1) faults.push(`the table is ${scrollHeight} px high on a ${height} px screen`)
    for (const selector of ['.human-hand', '.bid-button']) {
      const bottom = document.querySelector(selector)?.getBoundingClientRect().bottom ?? Infinity
      if (bottom > height + 1) faults.push(`${selector} ends at ${Math.round(bottom)} on a ${height} px screen`)
    }
    const board = document.querySelector('.table-board')!.getBoundingClientRect()
    for (const part of document.querySelectorAll('.table-board :is(.player-label, .bot-hand, .playing-card, .sealed-card, .bid-reveal, .prize-queue, .prize-strip)')) {
      const box = part.getBoundingClientRect()
      if (visible(part) && (box.top < board.top - 2 || box.bottom > board.bottom + 2 || box.left < board.left - 2 || box.right > board.right + 2)) faults.push(`${name(part)} is not wholly on the board`)
    }
    const prize = document.querySelector('.prize-card-wrap .playing-card')!.getBoundingClientRect().height
    if (prize < 60) faults.push(`the prize card is only ${Math.round(prize)} px high`)
  }
  return [...new Set(faults)]
}

async function check(page: Page, screen: string, { table = false } = {}) {
  const touch = await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
  // `poll`, because a layout can settle a frame after what the test waited for.
  await expect.poll(() => page.evaluate(measure, { touch, table }), { message: `${screen} at ${page.viewportSize()?.width}×${page.viewportSize()?.height}`, timeout: 3_000 }).toEqual([])
}

async function visit(browser: Browser, [width, height]: readonly [number, number], touch: boolean, store: Record<string, object> = {}, url = '/') {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: 'reduce', serviceWorkers: 'block' })
  await context.addInitScript((entries) => {
    if (sessionStorage.getItem('seeded')) return
    sessionStorage.setItem('seeded', 'yes')
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, JSON.stringify(value))
  }, store)
  const page = await context.newPage()
  await page.goto(url)
  // The web fonts are wider than the fonts a page starts with, so nothing is measured before they are there.
  await page.evaluate(() => Promise.all([...document.fonts].map((face) => face.load())))
  return page
}

const resume = async (page: Page) => {
  await page.getByRole('button', { name: /Resume match/ }).click()
  await expect(page.locator('.human-hand')).toBeVisible({ timeout: 50_000 })
}

// The phone project measures the phones and the desktop project the rest, so each runs once.
for (const [touch, sizes] of [[true, PHONES], [false, LARGER]] as const) for (const size of sizes) {
  const [width, height] = size
  test.describe(`${width}×${height}`, () => {
    test.beforeEach(({ isMobile }) => test.skip(isMobile !== touch, 'measured by the other project'))

    test('the home page and its dialogs fit the screen', async ({ browser }) => {
      const first = await visit(browser, size, touch)
      await expect(first.getByRole('button', { name: 'Play a guided first match' })).toBeInViewport({ ratio: 1 })
      // Every section is a tap away without scrolling.
      for (const link of ['Rivals', 'Friends', 'Daily', 'Watch', 'Record']) await expect(first.getByRole('link', { name: link, exact: true })).toBeInViewport({ ratio: 1 })
      await check(first, 'the home page on a first visit')
      await first.getByRole('button', { name: 'How to play' }).click()
      for (let step = 0; step < 3; step += 1) {
        const next = first.getByRole('dialog').getByRole('button', { name: step < 2 ? 'Next' : 'Got it' })
        await expect(next).toBeInViewport({ ratio: 1 })
        await check(first, `step ${step + 1} of the rules`)
        await next.click()
      }
      await first.getByRole('button', { name: 'Settings' }).click()
      await check(first, 'the settings')
      await first.keyboard.press('Escape')
      await first.getByRole('button', { name: 'About and privacy' }).click()
      await check(first, 'the about dialog')
      await first.context().close()

      const page = await visit(browser, size, touch, { [PLAYER]: RECORD, [MATCH]: saved(FOUR_ROUNDS) })
      await expect(page.getByTestId('achievements')).toBeVisible()
      await check(page, 'the home page with a record')
      await page.getByRole('button', { name: 'Resign' }).click()
      await check(page, 'the question before resigning')
      await page.context().close()
    })

    test('the results and watch mode fit the screen', async ({ browser }) => {
      const page = await visit(browser, size, touch, { [PLAYER]: player(), [MATCH]: saved(TWELVE_ROUNDS) })
      await resume(page)
      await page.locator('.human-hand button').click()
      await page.locator('.bid-button').click()
      await expect(page.locator('.final-score')).toBeInViewport({ ratio: 1, timeout: 15_000 })
      await page.getByRole('button', { name: 'Review my bids' }).click()
      await expect(page.locator('.grade-counts')).toBeVisible({ timeout: 60_000 })
      await page.getByText('Round by round').click()
      await check(page, 'the results')
      await page.context().close()

      const watch = await visit(browser, size, touch, { [PLAYER]: player() })
      await watch.getByRole('button', { name: /^Watch this match/ }).click()
      await expect(watch.locator('.watch-commentary')).toBeVisible({ timeout: 50_000 })
      await check(watch, 'watch mode')
      await watch.context().close()
    })

    test('a bot’s table fits the screen', async ({ browser }) => {
      // The fullest table: the helpers, a carried pot, and a hint above the hand.
      const page = await visit(browser, size, touch, { [PLAYER]: player({ settings: { revealSpeed: 'relaxed', helpers: true } }), [MATCH]: saved(FOUR_ROUNDS) })
      await resume(page)
      await check(page, 'the table with the helpers', { table: true })
      await page.getByRole('button', { name: 'Hint' }).click()
      await expect(page.getByRole('complementary', { name: 'Coach hint' })).toContainText(/Best (bid|mix)/, { timeout: 30_000 })
      await check(page, 'the table with a hint', { table: true })
      await page.locator('.human-hand button').last().click()
      await page.locator('.bid-button').click()
      await expect(page.locator('.bid-slot')).toHaveCount(2)
      await check(page, 'a reveal', { table: true })
      await page.context().close()

      // The variant with the most on the table, and its rules named beside the round.
      const open = await visit(browser, size, touch, { [PLAYER]: player(), [MATCH]: saved([], { tieRule: 'discard', prizeOrder: 'open' }) })
      await resume(open)
      await check(open, 'an open order', { table: true })
      await open.context().close()
    })

    test('an online match fits the screen', async ({ browser }) => {
      const ana = await visit(browser, size, touch, { [PLAYER]: player() })
      await ana.getByLabel('Your name').fill('Anastasia Winter')
      await ana.getByRole('button', { name: /^Create a room/ }).click()
      const link = await ana.getByRole('textbox', { name: 'Room link' }).inputValue()
      await check(ana, 'a room with one player')
      const ben = await visit(browser, size, touch, { [PLAYER]: player() }, link)
      await ben.getByLabel('Your name').fill('Bartholomew Wins')
      await check(ben, 'the invitation')
      await ben.getByRole('button', { name: /^Join the room/ }).click()
      for (const page of [ana, ben]) {
        await expect(page.getByRole('button', { name: 'Ready' })).toBeInViewport({ ratio: 1 })
        await check(page, 'the lobby')
      }
      for (const page of [ana, ben]) await page.getByRole('button', { name: 'Ready' }).click()
      for (const page of [ana, ben]) await expect(page.locator('.human-hand')).toBeVisible()
      await check(ana, 'an online match', { table: true })
      await ben.locator('.human-hand button').last().click()
      await ben.locator('.bid-button').click()
      await expect(ana.locator('.rival-has-bid')).toBeVisible()
      await check(ana, 'a friend who has bid', { table: true })
      await check(ben, 'waiting for a friend', { table: true })
      await ben.context().close()
      await expect(ana.getByRole('complementary', { name: 'Connection' })).toBeVisible()
      await check(ana, 'a friend who disconnected', { table: true })
      await ana.getByRole('button', { name: 'Resign' }).click()
      await check(ana, 'the question before resigning')
      await ana.context().close()
    })
  })
}

test('phones may draw under the notch, and the pages keep clear of it', () => {
  expect(readFileSync('index.html', 'utf8')).toContain('viewport-fit=cover')
})
