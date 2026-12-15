import type { LadderTier } from './engine'
import { isLadderTier, outcomeOf, TIERS, type Outcome } from './stats'
import type { MatchSummary } from './storage'

/**
 * Where each tier sits on the Elo scale, from the shipped tiers' league
 * (`training/reports/league-tiers-v2/`, Bradley–Terry, a random bidder = 0). Adjacent tiers are
 * about 190 apart, and each beats the one below about 0.75 head to head. If a release changes the
 * tiers, update these from its league report. Echo (plan 6.5) has no fixed strength, so matches
 * against it don't count.
 */
export const TIER_ELO: Readonly<Record<LadderTier, number>> = { beginner: 91, casual: 279, skilled: 461, expert: 672 }

/** The latest matches that count, so a player who improves is not held back by old results. */
export const RATING_WINDOW = 50
/** Matches needed before a rating is shown. */
export const MIN_RATED_MATCHES = 3

/** A weak prior (Casual level, wide) keeps a streak of wins or losses from running off to infinity. */
const PRIOR_MEAN = TIER_ELO.casual
const PRIOR_SD = 300
const ELO_SCALE = Math.LN10 / 400
const SEARCH_LOW = -1000
const SEARCH_HIGH = 2000
/** About 80% of the probability lies within this many standard deviations. */
const RANGE_Z = 1.28

export interface Rating {
  /** Estimated Elo, rounded to 5. */
  readonly elo: number
  /** An 80% range, rounded to 5. */
  readonly low: number
  readonly high: number
  /** The tier closest to the estimate. */
  readonly level: LadderTier
  /** Matches that went into the estimate. */
  readonly matches: number
}

export interface TierPoint {
  readonly tier: LadderTier
  readonly elo: number
}

export const TIER_LADDER: readonly TierPoint[] = TIERS.map((tier) => ({ tier, elo: TIER_ELO[tier] }))

const SCORE: Record<Outcome, number> = { win: 1, draw: 0.5, loss: 0 }

/** Chance that a player rated `rating` scores a point against a rival rated `opponent`. */
export function expectedScore(rating: number, opponent: number): number {
  return 1 / (1 + 10 ** ((opponent - rating) / 400))
}

/** The tier whose Elo is nearest. Below Beginner and above Expert clamp to those tiers. */
export function nearestTier(elo: number): LadderTier {
  let best = TIER_LADDER[0]
  for (const point of TIER_LADDER) if (Math.abs(point.elo - elo) < Math.abs(best.elo - elo)) best = point
  return best.tier
}

/**
 * Maximum a-posteriori Elo from the latest matches (newest first, as storage keeps them). Each
 * match is a game against a tier of known Elo; a win scores 1, a draw ½, and a forfeit is a loss.
 * Returns null until MIN_RATED_MATCHES matches are in. Matches against Echo are left out.
 */
export function estimateRating(matches: readonly MatchSummary[]): Rating | null {
  const recent = matches.flatMap((match) => (isLadderTier(match.difficulty) ? [{ ...match, difficulty: match.difficulty }] : [])).slice(0, RATING_WINDOW)
  if (recent.length < MIN_RATED_MATCHES) return null
  const games = recent.map((match) => ({ opponent: TIER_ELO[match.difficulty], score: SCORE[outcomeOf(match)] }))

  // The log posterior is concave, so its slope falls steadily and bisection finds the peak.
  const slope = (rating: number) =>
    ELO_SCALE * games.reduce((sum, game) => sum + game.score - expectedScore(rating, game.opponent), 0) - (rating - PRIOR_MEAN) / PRIOR_SD ** 2
  let low = SEARCH_LOW
  let high = SEARCH_HIGH
  for (let step = 0; step < 60; step++) {
    const middle = (low + high) / 2
    if (slope(middle) > 0) low = middle
    else high = middle
  }
  const elo = (low + high) / 2

  const information =
    ELO_SCALE ** 2 * games.reduce((sum, game) => sum + expectedScore(elo, game.opponent) * (1 - expectedScore(elo, game.opponent)), 0) + 1 / PRIOR_SD ** 2
  const spread = RANGE_Z / Math.sqrt(information)
  const round = (value: number) => Math.round(value / 5) * 5
  return { elo: round(elo), low: round(elo - spread), high: round(elo + spread), level: nearestTier(elo), matches: recent.length }
}
