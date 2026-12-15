import { describe, expect, it } from 'vitest'
import { achievementStatus, BIG_POT, DAILY_STREAK_GOAL, earnedAchievementIds, isAchievementUnlock, justUnlocked, REGULAR_GOAL, unlockAchievements, WIN_STREAK_GOAL, type AchievementId } from '../game/achievements'
import type { Difficulty, MatchWinner } from '../game/engine'
import type { DailyResult } from '../game/daily'
import type { MatchSummary } from '../game/storage'

const TODAY = '2026-12-15'

function match(result: MatchWinner, difficulty: Difficulty = 'casual', extra: Partial<MatchSummary> = {}): MatchSummary {
  return {
    id: `${Math.random()}`, playedAt: '2026-12-15T00:00:00.000Z', difficulty, modelVersion: 'v',
    humanScore: result === 'human' ? 46 : 20, botScore: result === 'human' ? 20 : 46, result, ...extra,
  }
}

/** Round-level fields as a match saved in this version carries them. */
const clean = { ties: 0, biggestPot: 5, tookFinalPot: false }

function daily(date: string): DailyResult {
  return { date, result: 'bot', humanScore: 20, botScore: 46, rounds: 'LLLLLLLLLLLLL' }
}

/** Consecutive days ending on `end`, oldest first, as the record stores them. */
function days(count: number, end: string): DailyResult[] {
  const [year, month, day] = end.split('-').map(Number)
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1, day - (count - 1 - index)))
    return daily(date.toISOString().slice(0, 10))
  })
}

function earned(matches: MatchSummary[], extra: { daily?: DailyResult[] } = {}): Set<AchievementId> {
  return earnedAchievementIds({ matches, daily: extra.daily ?? [], today: TODAY })
}

describe('achievements', () => {
  it('starts with nothing earned', () => {
    expect(earned([]).size).toBe(0)
    expect(earned([match('bot')]).size).toBe(0)
  })

  it('earns a first win and a tier badge for each rival beaten', () => {
    expect(earned([match('human', 'beginner')])).toEqual(new Set(['first-win', 'beat-beginner']))
    // A draw or a forfeit is not a win over the rival.
    expect(earned([match('draw', 'skilled'), match('bot', 'expert', { forfeit: true })]).size).toBe(0)
  })

  it('earns the rival sweep only once every tier has been beaten', () => {
    const three = [match('human', 'beginner'), match('human', 'casual'), match('human', 'skilled')]
    expect(earned(three).has('rival-sweep')).toBe(false)
    expect(earned([...three, match('human', 'expert')]).has('rival-sweep')).toBe(true)
  })

  it('needs no tied round for a clean sheet, and only counts matches with the round fields', () => {
    expect(earned([match('human', 'casual', { ...clean, ties: 1 })]).has('clean-sheet')).toBe(false)
    expect(earned([match('human', 'casual', clean)]).has('clean-sheet')).toBe(true)
    // A draw with no ties is not a win.
    expect(earned([match('draw', 'casual', clean)]).has('clean-sheet')).toBe(false)
    // An older match has no round fields, so it can't earn the badge.
    expect(earned([match('human')]).has('clean-sheet')).toBe(false)
  })

  it('earns the final pot for taking the last round, win or lose', () => {
    expect(earned([match('bot', 'casual', { ...clean, tookFinalPot: true })]).has('final-pot')).toBe(true)
    expect(earned([match('bot', 'casual', clean)]).has('final-pot')).toBe(false)
  })

  it(`earns the big pot at ${BIG_POT} points`, () => {
    expect(earned([match('human', 'casual', { ...clean, biggestPot: BIG_POT - 1 })]).has('big-pot')).toBe(false)
    expect(earned([match('human', 'casual', { ...clean, biggestPot: BIG_POT })]).has('big-pot')).toBe(true)
  })

  it(`earns the win streak at ${WIN_STREAK_GOAL} in a row`, () => {
    const wins = Array.from({ length: WIN_STREAK_GOAL }, () => match('human'))
    expect(earned(wins.slice(1)).has('win-streak')).toBe(false)
    expect(earned(wins).has('win-streak')).toBe(true)
  })

  it(`earns the daily habit at ${DAILY_STREAK_GOAL} days in a row, and the regular at ${REGULAR_GOAL} matches`, () => {
    expect(earned([], { daily: days(DAILY_STREAK_GOAL - 1, TODAY) }).has('daily-streak')).toBe(false)
    expect(earned([], { daily: days(DAILY_STREAK_GOAL, TODAY) }).has('daily-streak')).toBe(true)
    expect(earned(Array.from({ length: REGULAR_GOAL - 1 }, () => match('bot'))).has('regular')).toBe(false)
    expect(earned(Array.from({ length: REGULAR_GOAL }, () => match('bot'))).has('regular')).toBe(true)
  })
})

describe('achievement unlocks', () => {
  it('records each new achievement once, keeping its first date', () => {
    const first = unlockAchievements([], { matches: [match('human', 'beginner')], daily: [], today: TODAY }, '2026-12-14T10:00:00.000Z')
    expect(first).toEqual([{ id: 'first-win', earnedAt: '2026-12-14T10:00:00.000Z' }, { id: 'beat-beginner', earnedAt: '2026-12-14T10:00:00.000Z' }])

    const later = unlockAchievements(first, { matches: [match('human', 'beginner'), match('human', 'beginner')], daily: [], today: TODAY }, '2026-12-15T10:00:00.000Z')
    expect(later).toHaveLength(2)
    expect(later[0]).toEqual(first[0])
  })

  it('keeps an unlock after its match has dropped out of the saved history', () => {
    const stored = [{ id: 'beat-expert' as const, earnedAt: '2026-01-01T00:00:00.000Z' }]
    const after = unlockAchievements(stored, { matches: [match('bot')], daily: [], today: TODAY }, '2026-12-15T00:00:00.000Z')
    expect(after).toEqual(stored)
    const status = achievementStatus({ matches: [match('bot')], daily: [], today: TODAY, achievements: after })
    expect(status.find((item) => item.id === 'beat-expert')).toMatchObject({ earned: true, earnedAt: '2026-01-01T00:00:00.000Z' })
  })

  it('lists every achievement in order, earned or locked', () => {
    const status = achievementStatus({ matches: [match('human', 'casual')], daily: [], today: TODAY, achievements: [] })
    expect(status).toHaveLength(12)
    expect(status[0]).toMatchObject({ id: 'first-win', title: 'First win', earned: true })
    expect(status.find((item) => item.id === 'beat-expert')).toMatchObject({ title: 'Beat Sable', earned: false, earnedAt: null })
  })

  it('validates stored unlocks', () => {
    expect(isAchievementUnlock({ id: 'first-win', earnedAt: '2026-12-15T00:00:00.000Z' })).toBe(true)
    expect(isAchievementUnlock({ id: 'made-up', earnedAt: '2026-12-15T00:00:00.000Z' })).toBe(false)
    expect(isAchievementUnlock({ id: 'first-win' })).toBe(false)
    expect(isAchievementUnlock(null)).toBe(false)
  })
})

describe('achievements a match just earned (plan 6.10)', () => {
  const at = '2026-12-15T10:00:00.000Z'
  const ids = (list: readonly { id: AchievementId }[]) => list.map((item) => item.id)

  it('lists the unlocks a save added, with their titles', () => {
    const input = { matches: [match('bot', 'beginner')], daily: [], today: TODAY }
    const after = unlockAchievements([], { ...input, matches: [match('human', 'beginner'), ...input.matches] }, at)
    const unlocked = justUnlocked({ achievements: [], input }, after)
    expect(ids(unlocked)).toEqual(['first-win', 'beat-beginner'])
    expect(unlocked[1]).toMatchObject({ title: 'Beat Pip', earned: true, earnedAt: at })
  })

  it('leaves out badges the record already earned, even when the save backfills them', () => {
    // A save from before 6.9: a win over Juno is on record but no unlocks are stored yet.
    const input = { matches: [match('human', 'casual')], daily: [], today: TODAY }
    const after = unlockAchievements([], { ...input, matches: [match('human', 'beginner'), ...input.matches] }, at)
    expect(ids(after)).toEqual(['first-win', 'beat-beginner', 'beat-casual'])
    expect(ids(justUnlocked({ achievements: [], input }, after))).toEqual(['beat-beginner'])
  })

  it('leaves out badges unlocked before, even if their match has left the history', () => {
    const stored = [{ id: 'beat-expert' as const, earnedAt: '2026-01-01T00:00:00.000Z' }]
    const input = { matches: [], daily: [], today: TODAY }
    const after = unlockAchievements(stored, { ...input, matches: [match('human', 'expert')] }, at)
    expect(ids(justUnlocked({ achievements: stored, input }, after))).toEqual(['first-win'])
  })

  it('is empty when nothing new was earned', () => {
    const input = { matches: [match('human', 'casual')], daily: [], today: TODAY }
    const stored = unlockAchievements([], input, at)
    const after = unlockAchievements(stored, { ...input, matches: [match('bot', 'casual'), ...input.matches] }, at)
    expect(justUnlocked({ achievements: stored, input }, after)).toEqual([])
  })
})
