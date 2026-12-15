import { describe, expect, it } from 'vitest'
import {
  dailyGrid, dailyKey, dailyResultOf, dailySeed, dailyShareText, dailyStats, isDailyKey, isDailyResult, shiftDay, siteLink, withDailyResult,
  type DailyResult,
} from '../game/daily'
import { applyBidPair, shuffledPrizes, startMatch } from '../game/engine'

const result = (date: string, outcome: DailyResult['result'] = 'human'): DailyResult => ({ date, result: outcome, humanScore: 50, botScore: 41, rounds: 'WLWTWWLLWWLWW' })

describe('daily deal', () => {
  it('gives every device the same seed for a date, and different dates different deals', () => {
    expect(dailySeed('2026-12-15')).toBe(dailySeed('2026-12-15'))
    const seeds = new Set(Array.from({ length: 60 }, (_, day) => dailySeed(shiftDay('2026-12-01', day))))
    expect(seeds.size).toBe(60)
    // Pinned so a refactor can't silently change everyone's deal: it is shared across devices and releases.
    expect(dailySeed('2026-12-15')).toBe(3547949947)
    expect(shuffledPrizes(dailySeed('2026-12-15'))).toEqual(shuffledPrizes(dailySeed('2026-12-15')))
  })

  it('keys the day by the local calendar date', () => {
    expect(dailyKey(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
    expect(dailyKey(new Date(2026, 11, 31, 0, 1))).toBe('2026-12-31')
    expect(isDailyKey('2026-02-29')).toBe(false)
    expect(isDailyKey('2024-02-29')).toBe(true)
    expect(isDailyKey('15-12-2026')).toBe(false)
  })

  it('moves across month, year and leap-day boundaries', () => {
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28')
    expect(shiftDay('2024-03-01', -1)).toBe('2024-02-29')
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01')
  })

  it('counts a streak of consecutive days, kept alive until the day is over', () => {
    const played = ['2026-12-12', '2026-12-13', '2026-12-14'].map((date) => result(date))
    expect(dailyStats(played, '2026-12-14').streak).toBe(3)
    // Today's deal is still open: yesterday's streak holds.
    expect(dailyStats(played, '2026-12-15').streak).toBe(3)
    // A missed day ends it.
    expect(dailyStats(played, '2026-12-16').streak).toBe(0)
    expect(dailyStats([...played, result('2026-12-09')], '2026-12-14')).toMatchObject({ streak: 3, bestStreak: 3, played: 4 })
    expect(dailyStats([], '2026-12-15')).toEqual({ played: 0, wins: 0, streak: 0, bestStreak: 0 })
  })

  it('counts wins and the best streak across a gap', () => {
    const results = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-12-01'].map((date, index) => result(date, index % 2 ? 'bot' : 'human'))
    expect(dailyStats(results, '2026-12-01')).toMatchObject({ wins: 3, streak: 1, bestStreak: 4 })
  })

  it('keeps the first result of a date, newest first', () => {
    const first = result('2026-12-14', 'bot')
    const all = withDailyResult(withDailyResult([], first), result('2026-12-15'))
    expect(all.map((item) => item.date)).toEqual(['2026-12-15', '2026-12-14'])
    expect(withDailyResult(all, result('2026-12-14', 'human'))).toBe(all)
  })

  it('builds the grid from the rounds, padding unplayed rounds', () => {
    expect(dailyGrid(result('2026-12-15'))).toBe('🟩🟥🟩🟨🟩🟩🟥🟥🟩🟩🟥🟩🟩')
    expect(dailyGrid({ ...result('2026-12-15'), rounds: 'WL', forfeit: true })).toBe(`🟩🟥${'⬛'.repeat(11)}`)
  })

  it('writes the share text with the verdict, score, grid and link', () => {
    const text = dailyShareText(result('2026-12-15'), 'Sable', 'https://example.test/')
    expect(text.split('\n')).toEqual(['GOPS Daily 15 Dec vs Sable', 'won 50–41', '🟩🟥🟩🟨🟩🟩🟥🟥🟩🟩🟥🟩🟩', 'https://example.test/'])
    expect(dailyShareText({ ...result('2026-12-15'), forfeit: true }, 'Sable', 'x')).toContain('left unfinished')
  })

  it('reads a finished match, and a forfeited one, into a result', () => {
    let state = startMatch(7)
    expect(dailyResultOf('2026-12-15', state)).toBeNull()
    state = applyBidPair(state, 13, 1)
    expect(dailyResultOf('2026-12-15', state, true)).toMatchObject({ result: 'bot', forfeit: true, rounds: 'W' })
    while (state.phase !== 'complete') state = applyBidPair(state, state.remainingHumanBids[0], state.remainingBotBids[0])
    const done = dailyResultOf('2026-12-15', state)
    expect(done?.rounds).toHaveLength(13)
    expect(done?.result).toBe(state.winner)
    expect(isDailyResult(done)).toBe(true)
  })

  it('rejects malformed stored results', () => {
    expect(isDailyResult({ ...result('2026-12-15'), rounds: 'WLX' })).toBe(false)
    expect(isDailyResult({ ...result('2026-12-15'), date: 'today' })).toBe(false)
    expect(isDailyResult({ ...result('2026-12-15'), result: 'won' })).toBe(false)
    expect(isDailyResult(null)).toBe(false)
  })

  it('links to the page without a query or hash', () => {
    expect(siteLink('https://lukams.github.io/GopsBot/?seed=1&tier=casual#rival')).toBe('https://lukams.github.io/GopsBot/')
  })
})
