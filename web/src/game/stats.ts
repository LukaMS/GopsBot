import type { Difficulty, LadderTier } from './engine'
import type { MatchSummary } from './storage'

/** How a match went for the player. A forfeit is a loss. */
export type Outcome = 'win' | 'loss' | 'draw'

/** The calibrated ladder, weakest first. */
export const TIERS: readonly LadderTier[] = ['beginner', 'casual', 'skilled', 'expert']
/** Every rival the record counts: the ladder, then Echo. */
export const RIVALS: readonly Difficulty[] = [...TIERS, 'adaptive']

export function isLadderTier(difficulty: Difficulty): difficulty is LadderTier {
  return (TIERS as readonly Difficulty[]).includes(difficulty)
}

/** How many recent matches the form strip shows. */
export const FORM_LENGTH = 10

export interface Tally {
  readonly games: number
  readonly wins: number
  readonly losses: number
  readonly draws: number
  readonly forfeits: number
  /** Wins over games, or null before the first match. */
  readonly winRate: number | null
}

export interface Streak {
  readonly outcome: Outcome
  readonly length: number
}

export interface RecordStats extends Tally {
  readonly byTier: Readonly<Record<Difficulty, Tally>>
  /** The run of same outcomes that the latest match ends, or null with no matches. */
  readonly current: Streak | null
  /** The longest run of wins in the record. */
  readonly bestWinStreak: number
  /** The latest matches, newest first, at most FORM_LENGTH long. */
  readonly form: readonly Outcome[]
}

export function outcomeOf(match: Pick<MatchSummary, 'result'>): Outcome {
  if (match.result === 'human') return 'win'
  if (match.result === 'draw') return 'draw'
  return 'loss'
}

export function tally(matches: readonly Pick<MatchSummary, 'result' | 'forfeit'>[]): Tally {
  const wins = matches.filter((match) => outcomeOf(match) === 'win').length
  const games = matches.length
  return {
    games,
    wins,
    losses: matches.filter((match) => outcomeOf(match) === 'loss').length,
    draws: matches.filter((match) => outcomeOf(match) === 'draw').length,
    forfeits: matches.filter((match) => match.forfeit).length,
    winRate: games === 0 ? null : wins / games,
  }
}

/**
 * Summarises the saved matches. `matches` is newest first, as `storage.ts` keeps it, so the
 * current streak and the form strip read from the front.
 */
export function recordStats(matches: readonly MatchSummary[]): RecordStats {
  const byTier = Object.fromEntries(
    RIVALS.map((tier) => [tier, tally(matches.filter((match) => match.difficulty === tier))]),
  ) as Record<Difficulty, Tally>

  let current: Streak | null = null
  if (matches.length > 0) {
    const outcome = outcomeOf(matches[0])
    let length = 0
    while (length < matches.length && outcomeOf(matches[length]) === outcome) length++
    current = { outcome, length }
  }

  let bestWinStreak = 0
  let run = 0
  for (const match of matches) {
    run = outcomeOf(match) === 'win' ? run + 1 : 0
    bestWinStreak = Math.max(bestWinStreak, run)
  }

  return {
    ...tally(matches),
    byTier,
    current,
    bestWinStreak,
    form: matches.slice(0, FORM_LENGTH).map(outcomeOf),
  }
}
