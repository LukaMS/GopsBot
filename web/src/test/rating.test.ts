import { describe, expect, it } from 'vitest'
import type { Difficulty, MatchWinner } from '../game/engine'
import { estimateRating, expectedScore, MIN_RATED_MATCHES, nearestTier, RATING_WINDOW, TIER_ELO } from '../game/rating'
import type { MatchSummary } from '../game/storage'

function match(result: MatchWinner, difficulty: Difficulty, forfeit = false): MatchSummary {
  return {
    id: `${Math.random()}`, playedAt: '2026-12-15T00:00:00.000Z', difficulty, modelVersion: 'v',
    humanScore: result === 'human' ? 46 : 20, botScore: result === 'human' ? 20 : 46, result, ...(forfeit ? { forfeit: true } : {}),
  }
}

/** n matches against one tier with the given number of wins, the rest losses. */
function record(tier: Difficulty, wins: number, games: number): MatchSummary[] {
  return Array.from({ length: games }, (_, index) => match(index < wins ? 'human' : 'bot', tier))
}

describe('player rating', () => {
  it('needs a few matches first', () => {
    expect(estimateRating([])).toBeNull()
    expect(estimateRating(record('casual', 1, MIN_RATED_MATCHES - 1))).toBeNull()
    expect(estimateRating(record('casual', 1, MIN_RATED_MATCHES))).not.toBeNull()
  })

  it('has the calibrated tiers in order, about 190 apart', () => {
    expect(TIER_ELO.beginner).toBeLessThan(TIER_ELO.casual)
    expect(TIER_ELO.casual).toBeLessThan(TIER_ELO.skilled)
    expect(TIER_ELO.skilled).toBeLessThan(TIER_ELO.expert)
    expect(expectedScore(TIER_ELO.casual, TIER_ELO.beginner)).toBeCloseTo(0.75, 1)
  })

  it('puts an even record against a tier at that tier', () => {
    const skilled = estimateRating(record('skilled', 20, 40))!
    expect(Math.abs(skilled.elo - TIER_ELO.skilled)).toBeLessThan(25)
    expect(skilled.level).toBe('skilled')
    expect(skilled.low).toBeLessThan(skilled.elo)
    expect(skilled.high).toBeGreaterThan(skilled.elo)
  })

  it('moves up with wins and down with losses against the same tier', () => {
    const strong = estimateRating(record('casual', 15, 20))!
    const weak = estimateRating(record('casual', 5, 20))!
    expect(strong.elo).toBeGreaterThan(TIER_ELO.casual)
    expect(weak.elo).toBeLessThan(TIER_ELO.casual)
  })

  it('counts a win over a stronger tier for more', () => {
    const beatSable = estimateRating(record('expert', 10, 20))!
    const beatPip = estimateRating(record('beginner', 10, 20))!
    expect(beatSable.elo).toBeGreaterThan(beatPip.elo + 400)
    expect(beatSable.level).toBe('expert')
    expect(beatPip.level).toBe('beginner')
  })

  it('stays finite after a perfect or empty record, and widens the range with few matches', () => {
    const wins = estimateRating(record('expert', 5, 5))!
    const losses = estimateRating(record('beginner', 0, 5))!
    expect(Number.isFinite(wins.elo)).toBe(true)
    expect(Number.isFinite(losses.elo)).toBe(true)
    expect(wins.elo).toBeGreaterThan(TIER_ELO.expert)
    expect(losses.elo).toBeLessThan(TIER_ELO.beginner)
    const few = estimateRating(record('casual', 2, 4))!
    const many = estimateRating(record('casual', 20, 40))!
    expect(few.high - few.low).toBeGreaterThan(many.high - many.low)
  })

  it('scores a draw as half a point and a forfeit as a loss', () => {
    const draws = estimateRating(Array.from({ length: 10 }, () => match('draw', 'skilled')))!
    expect(Math.abs(draws.elo - TIER_ELO.skilled)).toBeLessThan(30)
    const forfeits = estimateRating(Array.from({ length: 10 }, () => match('bot', 'casual', true)))!
    expect(forfeits.elo).toBeLessThan(TIER_ELO.beginner)
  })

  it('looks only at the latest matches', () => {
    // Newest first: 50 even games against Mara, then 50 old wins over Pip that must not count.
    const recent = record('skilled', 25, RATING_WINDOW)
    const old = record('beginner', RATING_WINDOW, RATING_WINDOW)
    const rating = estimateRating([...recent, ...old])!
    expect(rating.matches).toBe(RATING_WINDOW)
    expect(rating.elo).toBe(estimateRating(recent)!.elo)
  })

  it('names the nearest tier', () => {
    expect(nearestTier(-300)).toBe('beginner')
    expect(nearestTier(380)).toBe('skilled')
    expect(nearestTier(1200)).toBe('expert')
  })
})
