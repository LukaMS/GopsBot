import { expect, test, type Page } from '@playwright/test'
import { dailyKey, dailySeed } from '../src/game/daily'

// Loading the bot can take most of a minute on a cold CI runner with several browsers starting
// at once, so these tests need more than Playwright's default 30 s budget (the load wait alone is 50 s).
test.describe.configure({ timeout: 90_000 })

async function enterBeginnerTable(page: Page) {
  await page.goto('/')
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await page.getByRole('button', { name: /Beginner Pip/i }).click()
  await page.getByRole('button', { name: 'Play Beginner' }).click()
  await expect(page.locator('.bot-zone .rival-name')).toBeVisible({ timeout: 50000 })
}

async function waitForNextRound(page: Page, round: number) {
  await expect(page.locator('section.table')).not.toHaveClass(/is-revealing/, { timeout: 8000 })
  await expect(page.locator('.round-marker strong')).toHaveText(String(round).padStart(2, '0'))
}

test('the first screen links to the rival picker', async ({ page }) => {
  await page.goto('/')
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()

  const link = page.getByRole('link', { name: 'Choose your rival' })
  await expect(link).toBeInViewport()
  await link.click()
  await expect(page.getByRole('heading', { name: 'How sharp should the table be?' })).toBeInViewport({ timeout: 5000 })
})

test('a first visit offers a guided match against Beginner with tips for three rounds', async ({ page }) => {
  await page.goto('/')
  // No popup on a first visit.
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const guided = page.getByRole('button', { name: 'Play a guided first match' })
  await expect(guided).toBeInViewport()
  await guided.click()
  await expect(page.locator('.bot-zone .rival-name')).toHaveText('Pip', { timeout: 50000 })

  const tip = page.getByRole('complementary', { name: 'Coach tip' })
  await expect(tip).toContainText('Round 1.')
  await page.getByRole('button', { name: 'Got it' }).click()
  await expect(tip).toBeHidden()
  for (const round of [1, 2, 3]) {
    if (round > 1) await expect(tip).toContainText(`Round ${round}.`)
    await page.getByRole('button', { name: /^Bid .* of spades/ }).first().click()
    await page.getByRole('button', { name: /^Play / }).click()
    await waitForNextRound(page, round + 1)
  }
  await expect(tip).toBeHidden()

  // The offer is gone after the first guided match, and the rules stay one click away.
  await page.getByRole('button', { name: 'Return to home' }).click()
  await page.getByRole('button', { name: 'Forfeit', exact: true }).click()
  await page.getByRole('alertdialog', { name: 'Forfeit this match?' }).getByRole('button', { name: 'Forfeit' }).click()
  await expect(page.getByRole('button', { name: 'Play a guided first match' })).toHaveCount(0)
  await page.getByRole('button', { name: 'How to play' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
})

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

test('settings change the table immediately and persist', async ({ page }) => {
  await enterBeginnerTable(page)
  await page.getByRole('button', { name: 'Open settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(dialog).toBeVisible()
  // Click the visible labels, as a player would; the inputs underneath carry the state.
  await dialog.getByText('1 · 11 · 12 · 13').click()
  await dialog.getByText('Fast', { exact: true }).click()
  await dialog.getByText('Counting aids').click()
  // Sounds are off until the player opts in.
  await expect(dialog.getByRole('switch', { name: /Sound effects/ })).not.toBeChecked()
  await dialog.getByText('Sound effects').click()
  await expect(dialog.getByRole('switch', { name: /Sound effects/ })).toBeChecked()
  await expect(dialog.getByRole('radio', { name: '1 · 11 · 12 · 13' })).toBeChecked()
  await expect(dialog.getByRole('radio', { name: 'Fast' })).toBeChecked()
  await expect(dialog.getByRole('switch', { name: /Counting aids/ })).not.toBeChecked()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('button', { name: 'Open settings' })).toBeFocused()

  // Numbers instead of faces, and no counting aids on the table.
  await expect(page.getByRole('button', { name: /^Bid 13 of spades/ })).toBeVisible()
  await expect(page.getByRole('img', { name: /^Bot's remaining cards:/ })).toHaveCount(0)
  await expect(page.getByRole('list', { name: 'Prize cards' })).toHaveCount(0)
  await expect(page.getByText('The table is clear')).toBeVisible()

  // Fast mode halves both the reveal beats and the card animations.
  await expect(page.locator('main.game-shell')).toHaveAttribute('style', /--motion-scale: 0\.5/)
  // Focus is on the settings button after the dialog closed; K then Enter must still play the card.
  await page.keyboard.press('k')
  await page.keyboard.press('Enter')
  await expect(page.locator('.bid-slot.human .card-corner')).toHaveText('13')
  await waitForNextRound(page, 2)

  await page.reload()
  await page.getByRole('button', { name: /Resume match/ }).click()
  await expect(page.getByRole('button', { name: /^Bid 12 of spades/ })).toBeVisible()
  await page.getByRole('button', { name: 'Open settings' }).click()
  await expect(page.getByRole('radio', { name: 'Fast' })).toBeChecked()
  await expect(page.getByRole('switch', { name: /Counting aids/ })).not.toBeChecked()
  await expect(page.getByRole('switch', { name: /Sound effects/ })).toBeChecked()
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

  // If the new match can't load, nothing is forfeited: the saved match and the record stay as they were.
  // (Beginner and the catalogue are already cached, so block a tier that hasn't been fetched yet.)
  await page.route('**/models/casual-v2.gmlp', (route) => route.abort())
  await page.getByRole('button', { name: /Casual Juno/i }).click()
  await page.getByRole('button', { name: 'Play Casual' }).click()
  await replace.getByRole('button', { name: 'Forfeit and start' }).click()
  await expect(page.getByText('The bot couldn’t take its seat.')).toBeVisible()
  await expect(banner).toBeVisible()
  await expect(page.locator('.record-grid')).toContainText('Losses0')
  await page.unroute('**/models/casual-v2.gmlp')

  await banner.getByRole('button', { name: 'Forfeit' }).click()
  await page.getByRole('alertdialog', { name: 'Forfeit this match?' }).getByRole('button', { name: 'Forfeit' }).click()
  await expect(banner).toBeHidden()
  await expect(page.locator('.record-grid')).toContainText('Losses1incl. 1 forfeit')
})

test('serves the icons and a small share image at an absolute URL', async ({ page, request }) => {
  await page.goto('/')
  const image = await page.locator('meta[property="og:image"]').getAttribute('content')
  expect(image).toMatch(/^https:\/\/lukams\.github\.io\/GopsBot\//)
  const share = await request.get(`/${image!.split('/').pop()}`)
  expect(share.ok()).toBe(true)
  expect((await share.body()).length).toBeLessThan(300 * 1024)

  const icons = await page.locator('link[rel="icon"], link[rel="apple-touch-icon"]').evaluateAll((links) => links.map((link) => (link as HTMLLinkElement).href))
  expect(icons).toHaveLength(3)
  for (const icon of icons) expect((await request.get(icon)).ok(), icon).toBe(true)
})

test('"Finish now" plays out a decided match and records the same winner', async ({ page }) => {
  // Seed 42 deals 3, 12, 1, 11, 13, 4, 9. Winning the first seven rounds (13..7 against 7, 1..6) gives 53
  // points with only 38 left in play, so the match is clinched with six rounds still to go.
  await page.goto('/')
  await page.evaluate(() => {
    const bids = [7, 1, 2, 3, 4, 5, 6].map((bot, index) => [13 - index, bot])
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({ schemaVersion: 1, savedAt: new Date().toISOString(), difficulty: 'beginner', modelVersion: 'test', seed: 42, bids }))
  })
  await page.reload()
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await page.getByRole('button', { name: /Resume match/ }).click()
  await expect(page.locator('.round-marker strong')).toHaveText('08', { timeout: 50000 })
  await expect(page.getByText('You have clinched it')).toBeVisible()

  const finish = page.getByRole('button', { name: /Finish now/ })
  await expect(finish).toContainText('6 rounds left')
  await finish.click()

  await expect(page.getByRole('heading', { name: 'Well played.' })).toBeVisible({ timeout: 15000 })
  const humanScore = Number(await page.locator('.final-score strong').first().textContent())
  expect(humanScore).toBeGreaterThanOrEqual(53)
  await expect(page.locator('.final-score strong').last()).toHaveText(/^\d+$/)
  const record = await page.evaluate(() => JSON.parse(localStorage.getItem('gops.player-data.v1') ?? 'null').matches as Array<{ result: string; humanScore: number; botScore: number; forfeit?: boolean }>)
  expect(record).toHaveLength(1)
  expect(record[0]).toMatchObject({ result: 'human', humanScore })
  expect(record[0].humanScore + record[0].botScore).toBeLessThanOrEqual(91)
  expect(await page.evaluate(() => localStorage.getItem('gops.match-in-progress.v1'))).toBeNull()

  await page.getByRole('button', { name: 'Change difficulty' }).click()
  await expect(page.locator('.record-grid')).toContainText('Wins1')
})

test('the record breaks results down by rival, with the streak and the last ten', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => {
    // Newest first, as the app stores them: win vs Pip, win vs Sable, a forfeit loss to Pip, a draw vs Juno, a loss to Mara.
    const match = (id: number, result: string, difficulty: string, forfeit = false) => ({
      id: String(id), playedAt: new Date().toISOString(), difficulty, modelVersion: 'test',
      humanScore: result === 'human' ? 46 : 20, botScore: result === 'human' ? 20 : 46, result, ...(forfeit ? { forfeit: true } : {}),
    })
    const matches = [
      match(5, 'human', 'beginner'), match(4, 'human', 'expert'), match(3, 'bot', 'beginner', true),
      match(2, 'draw', 'casual'), match(1, 'bot', 'skilled'),
    ]
    localStorage.setItem('gops.player-data.v1', JSON.stringify({
      schemaVersion: 1, preferredDifficulty: 'casual', tutorialSeen: true, coachSeen: true,
      settings: { tapToPlay: true, revealSpeed: 'normal', cardLabels: 'faces', countingAids: true, soundEffects: false }, matches,
    }))
  })
  await page.reload()

  await expect(page.locator('.record-grid')).toContainText('Wins2')
  await expect(page.locator('.record-streaks')).toContainText('2 wins in a row')
  await expect(page.locator('.record-streaks')).toContainText('2 in a row')
  await expect(page.locator('.form-strip li')).toHaveCount(5)
  await expect(page.locator('.form-strip li').first()).toHaveAttribute('aria-label', 'Won')

  // Rows follow the tier order: Pip, Juno, Mara, Sable.
  const rows = page.locator('.tier-table tbody tr')
  await expect(rows).toHaveCount(4)
  await expect(rows.nth(0)).toContainText('Pip')
  await expect(rows.nth(0)).toContainText('1 forfeit')
  await expect(rows.nth(0)).toContainText('50%')
  await expect(rows.nth(1)).toContainText('0%')
  await expect(rows.nth(3)).toContainText('100%')

  // Five matches are enough for a rating, and it names a tier.
  await expect(page.getByTestId('rating')).toContainText(/You play at about (Beginner|Casual|Skilled|Expert) level/)
})

test('the results page recaps the match and offers a rematch, the next tier and the picker', async ({ page }) => {
  // The same clinched seed-42 match as above, finished at once, so the results come from a real engine.
  await page.goto('/')
  await page.evaluate(() => {
    const bids = [7, 1, 2, 3, 4, 5, 6].map((bot, index) => [13 - index, bot])
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({ schemaVersion: 1, savedAt: new Date().toISOString(), difficulty: 'beginner', modelVersion: 'test', seed: 42, bids }))
  })
  await page.reload()
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await page.getByRole('button', { name: /Resume match/ }).click()
  await expect(page.locator('.round-marker strong')).toHaveText('08', { timeout: 50000 })
  await page.getByRole('button', { name: /Finish now/ }).click()
  await expect(page.getByRole('heading', { name: 'Well played.' })).toBeVisible({ timeout: 15000 })

  await expect(page.getByRole('img', { name: /Score after each round/ })).toBeVisible()
  // A first win on a fresh record unlocks the first-win and Beat Pip badges (plan 6.10).
  const unlocks = page.getByTestId('match-unlocks')
  await expect(unlocks.getByRole('heading', { name: /achievements? unlocked/i })).toBeVisible()
  await expect(unlocks.locator('.achievement-title', { hasText: 'First win' })).toBeVisible()
  await expect(unlocks.locator('.achievement-title', { hasText: 'Beat Pip' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Key moments' })).toBeVisible()
  await expect(page.locator('.key-moments li strong', { hasText: 'Biggest pot' })).toBeVisible()
  await page.getByText('Round by round').click()
  await expect(page.locator('.round-recap tbody tr')).toHaveCount(13)

  // A win offers the next tier; a rematch deals the same seed again.
  await expect(page.getByRole('button', { name: /Try Casual/ })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Challenge link' })).toHaveValue(/\?seed=42&tier=beginner$/)
  await page.getByRole('button', { name: 'Rematch same deal' }).click()
  await expect(page.locator('.round-marker strong')).toHaveText('01', { timeout: 50000 })
  await expect(page.locator('.bot-zone .rival-name')).toHaveText('Pip')
  // The match is saved after the first bid; its seed shows it is the same deal.
  await page.keyboard.press('5')
  await page.keyboard.press('Enter')
  await waitForNextRound(page, 2)
  const seed = await page.evaluate(() => JSON.parse(localStorage.getItem('gops.match-in-progress.v1') ?? 'null')?.seed)
  expect(seed).toBe(42)
  await page.getByRole('button', { name: 'Return to home' }).click()
})

test('the results page leaves out badges the record had already earned before this version', async ({ page }) => {
  // A save from before achievements: a win over Pip on record, no unlocks stored. The first save after
  // the update backfills First win and Beat Pip, but this match didn't earn them.
  await page.goto('/')
  await page.evaluate(() => {
    localStorage.setItem('gops.player-data.v1', JSON.stringify({
      schemaVersion: 1, preferredDifficulty: 'beginner', tutorialSeen: true, coachSeen: true,
      settings: { tapToPlay: true, revealSpeed: 'normal', cardLabels: 'faces', countingAids: true, soundEffects: false },
      matches: [{ id: 'old', playedAt: '2026-12-01T00:00:00.000Z', difficulty: 'beginner', modelVersion: 'test', humanScore: 46, botScore: 20, result: 'human' }],
    }))
    const bids = [7, 1, 2, 3, 4, 5, 6].map((bot, index) => [13 - index, bot])
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({ schemaVersion: 1, savedAt: new Date().toISOString(), difficulty: 'beginner', modelVersion: 'test', seed: 42, bids }))
  })
  await page.reload()
  await page.getByRole('button', { name: /Resume match/ }).click()
  await expect(page.locator('.round-marker strong')).toHaveText('08', { timeout: 50000 })
  await page.getByRole('button', { name: /Finish now/ }).click()
  await expect(page.getByRole('heading', { name: 'Well played.' })).toBeVisible({ timeout: 15000 })

  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('gops.player-data.v1') ?? 'null').achievements as Array<{ id: string }>)
  expect(stored.map((unlock) => unlock.id)).toEqual(expect.arrayContaining(['first-win', 'beat-beginner']))
  await expect(page.locator('[data-testid="match-unlocks"] .achievement-title', { hasText: 'First win' })).toHaveCount(0)
  await expect(page.locator('[data-testid="match-unlocks"] .achievement-title', { hasText: 'Beat Pip' })).toHaveCount(0)
})

test('a challenge link offers the friend\'s deal and plays it with the same seed', async ({ page }) => {
  await page.goto('/?seed=42&tier=casual')
  await expect(page.getByRole('heading', { name: /Juno is waiting/ })).toBeVisible()
  await page.getByRole('button', { name: 'Play this deal' }).click()
  await expect(page.locator('.round-marker strong')).toHaveText('01', { timeout: 50000 })
  await expect(page.locator('.bot-zone .rival-name')).toHaveText('Juno')
  // The match is saved after the first bid, and the challenge leaves the address bar once it is played.
  await page.keyboard.press('5')
  await page.keyboard.press('Enter')
  await waitForNextRound(page, 2)
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('gops.match-in-progress.v1') ?? 'null'))
  expect(saved?.seed).toBe(42)
  expect(saved?.difficulty).toBe('casual')
  expect(new URL(page.url()).search).toBe('')
})

test('"Not now" dismisses a challenge and asks before forfeiting a saved match', async ({ page }) => {
  await page.goto('/?seed=7&tier=beginner')
  await expect(page.getByRole('heading', { name: /Pip is waiting/ })).toBeVisible()
  await page.getByRole('button', { name: 'Not now' }).click()
  await expect(page.getByRole('heading', { name: /Pip is waiting/ })).toHaveCount(0)
  expect(new URL(page.url()).search).toBe('')

  // With a match in progress, the challenge waits behind the usual confirmation.
  await page.goto('/')
  await page.evaluate(() => {
    const bids = [[13, 1]]
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({ schemaVersion: 1, savedAt: new Date().toISOString(), difficulty: 'beginner', modelVersion: 'test', seed: 42, bids }))
  })
  await page.goto('/?seed=7&tier=beginner')
  await page.getByRole('button', { name: 'Play this deal' }).click()
  await expect(page.getByRole('alertdialog', { name: 'Start a new match?' })).toBeVisible()
  await page.getByRole('button', { name: 'Resume instead' }).click()
  // The saved match has one bid, so it resumes at round 2.
  await expect(page.locator('.round-marker strong')).toHaveText('02', { timeout: 50000 })
})

test('the daily deal is the same seed for everyone, played once, shared as an emoji grid', async ({ page }) => {
  const today = dailyKey()
  await page.goto('/')
  const closeTutorial = page.getByRole('button', { name: 'Close tutorial' })
  if (await closeTutorial.isVisible()) await closeTutorial.click()
  await expect(page.getByRole('heading', { name: 'Today’s deal is the same for everyone.' })).toBeVisible()
  await page.getByRole('button', { name: 'Play today’s deal' }).click()
  await expect(page.locator('.bot-zone .rival-name')).toHaveText('Sable', { timeout: 50000 })
  await page.keyboard.press('5')
  await page.keyboard.press('Enter')
  await waitForNextRound(page, 2)
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('gops.match-in-progress.v1') ?? 'null'))
  expect(saved).toMatchObject({ seed: dailySeed(today), difficulty: 'expert', daily: today })

  // Leaving and coming back resumes the same daily deal rather than offering a new one.
  await page.getByRole('button', { name: 'Return to home' }).click()
  await expect(page.getByRole('button', { name: 'Resume today’s deal' })).toBeVisible()
  await page.evaluate((key) => {
    // Seven forced rounds, hoping to clinch: Finish now plays out the rest, otherwise the test plays them by hand.
    const prizes = JSON.parse(localStorage.getItem('gops.match-in-progress.v1') ?? '{}')
    const bids = [[13, 1], [12, 2], [11, 3], [10, 4], [9, 5], [8, 6], [7, 7]]
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({ ...prizes, bids, daily: key }))
  }, today)
  await page.reload()
  await page.getByRole('button', { name: 'Resume today’s deal' }).click()
  await expect(page.locator('.round-marker strong')).toHaveText('08', { timeout: 50000 })
  const finish = page.getByRole('button', { name: /Finish now/ })
  if (await finish.isVisible()) {
    await finish.click()
  } else {
    // This seed's deal didn't clinch after seven forced bids: play the rest by hand.
    for (let round = 8; round <= 13; round += 1) {
      await page.getByRole('button', { name: /^Bid .* of spades/ }).first().click()
      await page.getByRole('button', { name: /^Play / }).click()
      if (round < 13) await waitForNextRound(page, round + 1)
    }
  }
  await expect(page.getByRole('textbox', { name: 'Result to share' })).toBeVisible({ timeout: 30000 })
  const shareText = await page.getByRole('textbox', { name: 'Result to share' }).inputValue()
  expect(shareText).toMatch(/^GOPS Daily .+ vs Sable\n(won|lost|drew) \d+–\d+\n[🟩🟥🟨⬛]{13}\nhttp/u)

  const record = await page.evaluate(() => JSON.parse(localStorage.getItem('gops.player-data.v1') ?? 'null').daily as Array<{ date: string; rounds: string }>)
  expect(record).toHaveLength(1)
  expect(record[0].date).toBe(today)
  expect(record[0].rounds).toHaveLength(13)

  // Once played, the home card shows the result and no second try.
  await page.getByRole('button', { name: 'Change difficulty' }).click()
  await expect(page.getByRole('button', { name: 'Play today’s deal' })).toHaveCount(0)
  await expect(page.locator('#daily')).toContainText('Streak: 1 day in a row')
  await expect(page.locator('#daily').getByRole('textbox', { name: 'Result to share' })).toHaveValue(shareText)
})

test('forfeiting a daily deal records it as played', async ({ page }) => {
  const today = dailyKey()
  await page.goto('/')
  await page.evaluate((key) => {
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({ schemaVersion: 1, savedAt: new Date().toISOString(), difficulty: 'expert', modelVersion: 'test', seed: 5, bids: [[13, 1]], daily: key }))
  }, today)
  await page.reload()
  await page.getByRole('button', { name: 'Forfeit', exact: true }).click()
  await page.getByRole('alertdialog', { name: 'Forfeit this match?' }).getByRole('button', { name: 'Forfeit' }).click()
  await expect(page.locator('#daily')).toContainText('You left today’s deal unfinished')
  await expect(page.getByRole('button', { name: 'Play today’s deal' })).toHaveCount(0)
})
