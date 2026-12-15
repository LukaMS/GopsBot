import { describe, expect, it } from 'vitest'
import type { Difficulty, MatchWinner } from '../game/engine'
import { FORM_LENGTH, outcomeOf, recordStats } from '../game/stats'
import type { MatchSummary } from '../game/storage'

// Newest first, as the storage keeps them.
function match(result: MatchWinner, difficulty: Difficulty = 'casual', forfeit = false): MatchSummary {
  return {
    id: `${Math.random()}`,
    playedAt: '2026-12-15T00:00:00.000Z',
    difficulty,
    modelVersion: 'v',
    humanScore: result === 'human' ? 46 : 20,
    botScore: result === 'human' ? 20 : 46,
    result,
    ...(forfeit ? { forfeit: true } : {}),
  }
}

describe('record stats', () => {
  it('is empty before the first match', () => {
    const stats = recordStats([])
    expect(stats).toMatchObject({ games: 0, wins: 0, losses: 0, draws: 0, forfeits: 0, winRate: null, current: null, bestWinStreak: 0, form: [] })
    expect(stats.byTier.expert).toMatchObject({ games: 0, winRate: null })
  })

  it('splits results by tier and counts forfeits as losses', () => {
    const stats = recordStats([
      match('human', 'expert'),
      match('bot', 'beginner'),
      match('bot', 'beginner', true),
      match('draw', 'casual'),
      match('human', 'beginner'),
    ])
    expect(stats).toMatchObject({ games: 5, wins: 2, losses: 2, draws: 1, forfeits: 1 })
    expect(stats.winRate).toBeCloseTo(0.4)
    expect(stats.byTier.beginner).toEqual({ games: 3, wins: 1, losses: 2, draws: 0, forfeits: 1, winRate: 1 / 3 })
    expect(stats.byTier.casual).toEqual({ games: 1, wins: 0, losses: 0, draws: 1, forfeits: 0, winRate: 0 })
    expect(stats.byTier.skilled.games).toBe(0)
  })

  it('reports the streak the latest match ends', () => {
    expect(recordStats([match('human'), match('human'), match('bot')]).current).toEqual({ outcome: 'win', length: 2 })
    expect(recordStats([match('bot'), match('bot', 'casual', true), match('human')]).current).toEqual({ outcome: 'loss', length: 2 })
    expect(recordStats([match('draw'), match('human')]).current).toEqual({ outcome: 'draw', length: 1 })
  })

  it('finds the longest run of wins, and a draw or a loss breaks it', () => {
    const stats = recordStats([match('human'), match('bot'), match('human'), match('human'), match('human'), match('draw'), match('human')])
    expect(stats.bestWinStreak).toBe(3)
    expect(stats.current).toEqual({ outcome: 'win', length: 1 })
  })

  it('shows the last ten results, newest first', () => {
    const matches = [match('human'), ...Array.from({ length: 11 }, () => match('bot')), match('draw')]
    const stats = recordStats(matches)
    expect(stats.form).toHaveLength(FORM_LENGTH)
    expect(stats.form[0]).toBe('win')
    expect(stats.form.slice(1)).toEqual(Array(FORM_LENGTH - 1).fill('loss'))
  })

  it('maps results to outcomes', () => {
    expect(outcomeOf({ result: 'human' })).toBe('win')
    expect(outcomeOf({ result: 'bot' })).toBe('loss')
    expect(outcomeOf({ result: 'draw' })).toBe('draw')
  })
})
