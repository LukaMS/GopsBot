import { createRequire } from 'node:module'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'

// Plan 7.2: a friend match between two tabs of one browser, over BroadcastChannel.

const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js')
const PLAYER_KEY = 'gops.player-data.v1'
const MATCH_KEY = 'gops.match-in-progress.v1'

/** A bot match in progress and a record, which a friend match must leave exactly as they are. */
const SAVED_MATCH = JSON.stringify({ schemaVersion: 1, savedAt: '2026-01-01T00:00:00.000Z', difficulty: 'beginner', modelVersion: 'beginner-v1', seed: 42, bids: [[9, 2], [2, 9]] })
const PLAYER_DATA = JSON.stringify({
  schemaVersion: 1, preferredDifficulty: 'casual', tutorialSeen: true, coachSeen: true, settings: { revealSpeed: 'fast' },
  matches: [{ id: 'a', playedAt: '2026-12-14T10:00:00Z', difficulty: 'casual', modelVersion: 'v', humanScore: 50, botScore: 41, result: 'human' }],
})

test.describe.configure({ timeout: 90_000 })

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

/** Two tabs at the sizes every UI change is checked at: Ana hosts, and Ben joins from the second tab. */
async function twoTabs(context: BrowserContext, isMobile: boolean, rules = 'cards=7') {
  const size = isMobile ? { width: 390, height: 844 } : { width: 1366, height: 860 }
  const errors: string[] = []
  const open = async (query: string) => {
    const page = await context.newPage()
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize(size)
    await page.goto(`/?friend=local&${query}`)
    return page
  }
  const ana = await open(`name=Ana&${rules}`)
  await expect(ana.getByRole('heading', { name: 'One seat is free.' })).toBeVisible()
  const ben = await open('name=Ben')
  await expect(ana.getByRole('heading', { name: 'Ben is here.' })).toBeVisible()
  await expect(ben.getByRole('heading', { name: 'Ana is hosting.' })).toBeVisible()
  for (const page of [ana, ben]) await page.getByRole('button', { name: 'Ready' }).click()
  for (const page of [ana, ben]) await expect(page.locator('section.table')).toBeVisible()
  return { ana, ben, errors }
}

async function bid(page: Page, card: 'lowest' | 'highest') {
  const hand = page.getByRole('button', { name: /^Bid .* of spades/ })
  await (card === 'lowest' ? hand.first() : hand.last()).click()
  await page.getByRole('button', { name: /^Play / }).click()
}

const said = (page: Page) => page.locator('.bid-reveal')
/** A friend's table lists no rounds, so the page itself says how many have been played. */
const roundsPlayed = (page: Page, count: number) => expect(page.locator('main.game-shell')).toHaveAttribute('data-rounds-played', String(count))

/** The final score, as "mine-theirs". */
async function score(page: Page) {
  return (await page.locator('.final-score strong').allTextContents()).join('-')
}

test('two tabs play a 7-card match to the same result', async ({ context, isMobile }) => {
  await context.addInitScript(([playerKey, player, matchKey, match]) => {
    if (localStorage.getItem(playerKey) === null) {
      localStorage.setItem(playerKey, player)
      localStorage.setItem(matchKey, match)
    }
  }, [PLAYER_KEY, PLAYER_DATA, MATCH_KEY, SAVED_MATCH])
  const models: string[] = []
  context.on('request', (request) => {
    if (/\/models\//.test(request.url())) models.push(request.url())
  })
  const { ana, ben, errors } = await twoTabs(context, isMobile)
  await ben.emulateMedia({ reducedMotion: 'reduce' })

  // The guest plays by the host's rules, across from a name rather than a persona.
  for (const [page, friend] of [[ana, 'Ben'], [ben, 'Ana']] as const) {
    await expect(page.locator('main.game-shell')).toHaveAttribute('data-deck-size', '7')
    await expect(page.locator('main.game-shell')).not.toHaveAttribute('data-bot-engine')
    await expect(page.locator('.rival-name')).toHaveText(friend)
    // No helpers and no ledger against a friend.
    await expect(page.getByRole('img', { name: /remaining cards/ })).toHaveCount(0)
    await expect(page.getByRole('list', { name: 'Prize cards' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Ledger/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Hint', exact: true })).toHaveCount(0)
    await expect(page.locator('main')).not.toContainText(/Bot(?!h)/)
  }

  for (let round = 1; round <= 7; round += 1) {
    // They take turns to bid first.
    const [first, second, firstName, secondName] = round % 2 === 1 ? [ana, ben, 'Ana', 'Ben'] as const : [ben, ana, 'Ben', 'Ana'] as const
    await bid(first, 'highest')
    await expect(said(first)).toHaveText(`Waiting for ${secondName}`)
    await expect(first.locator('.bid-slot.human .sealed-card')).toHaveClass(/down/)
    await expect(first.locator('.bid-slot.bot .sealed-card')).toHaveClass(/empty/)
    await expect(first.locator('.human-hand button:enabled')).toHaveCount(0)
    await expect(said(second)).toHaveText(`${firstName} has bid. Choose your card.`)
    await expect(second.locator('.bid-slot.bot .sealed-card')).toHaveClass(/down/)
    if (round === 1) {
      await expectNoViolations(first)
      await expectNoViolations(second)
      const duration = (page: Page) => page.locator('.sealed-card.down').evaluate((card) => Number.parseFloat(getComputedStyle(card).animationDuration))
      expect(await duration(ana)).toBeGreaterThan(0.1)
      expect(await duration(ben)).toBeLessThan(0.001)
    }
    await bid(second, round % 3 === 0 ? 'highest' : 'lowest')
    for (const page of [ana, ben]) await expect(page.locator('.bid-slot .bid-flip')).toHaveCount(2)
    if (round < 7) {
      for (const page of [ana, ben]) {
        await expect(page.locator('section.table')).not.toHaveClass(/is-revealing/)
        await roundsPlayed(page, round)
      }
    }
  }

  for (const page of [ana, ben]) await expect(page.locator('.final-score')).toBeVisible()
  const [hers, his] = [await score(ana), await score(ben)]
  expect(hers.split('-').reverse().join('-')).toBe(his)
  const [mine, theirs] = hers.split('-').map(Number)
  await expect(ana.getByRole('heading', { level: 1 })).toHaveText(mine === theirs ? 'An even table.' : mine > theirs ? 'You take it.' : 'Ben takes it.')
  await expect(ben.getByRole('heading', { level: 1 })).toHaveText(mine === theirs ? 'An even table.' : mine > theirs ? 'Ana takes it.' : 'You take it.')
  await expectNoViolations(ana)

  // No model was loaded, and the bot match and record are untouched, before and after going home.
  expect(models).toEqual([])
  const stored = () => ana.evaluate(([player, match]) => [localStorage.getItem(player), localStorage.getItem(match)], [PLAYER_KEY, MATCH_KEY])
  expect(await stored()).toEqual([PLAYER_DATA, SAVED_MATCH])
  await ana.getByRole('button', { name: 'Leave' }).click()
  await expect(ana.getByRole('heading', { name: /Round 3 of 13/ })).toBeVisible()
  expect(new URL(ana.url()).search).toBe('')
  expect(await stored()).toEqual([PLAYER_DATA, SAVED_MATCH])
  expect(errors).toEqual([])
})

test('a decided match is finished by one player while the other keeps choosing', async ({ context, isMobile }) => {
  await context.addInitScript(([key, player]) => localStorage.setItem(key, player), [PLAYER_KEY, PLAYER_DATA])
  const { ana, ben, errors } = await twoTabs(context, isMobile, 'cards=7&order=open')
  const finish = ana.getByRole('button', { name: /^Finish now/ })
  let round = 0
  // Ana beats Ben's lowest card with her second lowest each round until she has more than the points left.
  while (await finish.count() === 0) {
    round += 1
    expect(round).toBeLessThan(7)
    await ana.getByRole('button', { name: /^Bid .* of spades/ }).nth(1).click()
    await ana.getByRole('button', { name: /^Play / }).click()
    await bid(ben, 'lowest')
    for (const page of [ana, ben]) {
      await roundsPlayed(page, round)
      await expect(page.locator('section.table')).not.toHaveClass(/is-revealing/)
    }
  }
  await finish.click()
  await expect(said(ana)).toHaveText('Playing your lowest cards. Waiting for Ben')
  while (await ben.locator('.final-score').count() === 0) {
    round += 1
    expect(round).toBeLessThanOrEqual(7)
    await expect(said(ben)).toHaveText('Ana has bid. Choose your card.')
    await bid(ben, 'lowest')
    if (round < 7) {
      await roundsPlayed(ben, round)
      await expect(ben.locator('section.table')).not.toHaveClass(/is-revealing/)
    } else {
      await expect(ben.locator('.final-score')).toBeVisible()
    }
  }
  await expect(ana.getByRole('heading', { name: 'You take it.' })).toBeVisible()
  expect((await score(ana)).split('-').reverse().join('-')).toBe(await score(ben))
  expect(errors).toEqual([])
})

test('resigning asks first, a third tab finds no seat, and leaving frees one', async ({ context, isMobile }) => {
  const { ana, ben, errors } = await twoTabs(context, isMobile)
  const third = await context.newPage()
  await third.goto('/?friend=local')
  await expect(third.getByRole('alert')).toContainText('already sitting at this table')

  await bid(ana, 'highest')
  await ben.getByRole('button', { name: 'Resign' }).click()
  const question = ben.getByRole('alertdialog', { name: 'Resign this match?' })
  await expectNoViolations(ben)
  await question.getByRole('button', { name: 'Keep playing' }).click()
  await expect(said(ben)).toHaveText('Ana has bid. Choose your card.')
  await ben.getByRole('button', { name: 'Resign' }).click()
  await question.getByRole('button', { name: 'Resign' }).click()
  await expect(ben.getByText('You resigned in round 1.')).toBeVisible()
  await expect(ana.getByRole('heading', { name: 'You take it.' })).toBeVisible()
  await expect(ana.getByText('Ben resigned in round 1.')).toBeVisible()

  for (const page of [ana, ben]) await page.getByRole('button', { name: 'Leave' }).click()
  await third.reload()
  await expect(third.getByRole('heading', { name: 'One seat is free.' })).toBeVisible()
  expect(errors).toEqual([])
})
