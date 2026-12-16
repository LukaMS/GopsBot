/**
 * The post-game review (plan 6.1): turns the coach's analysis of each position (`bot/analysis.ts`,
 * run in the worker) into a grade for each of the player's bids and the few mistakes worth a look.
 */
import type { PositionAnalysis } from '../bot/analysis'
import type { SearchPosition } from '../bot/search'
import { applyBidPair, startMatch, type MatchState, type Rank, type RoundResult } from './engine'
import { discardedPoints, matchOutlook } from './table'

/**
 * How a bid compares with best play. `decided` rounds came after the result was already settled,
 * and `forced` is the last round, where only one card is left; neither is graded.
 */
export type Grade = 'best' | 'good' | 'inaccuracy' | 'mistake' | 'blunder' | 'decided' | 'forced'

/** Win chance a bid may give away (expected match score, 0.01 = 1 point) and still get each grade. */
export const GRADE_LIMITS = { best: 0.005, good: 0.02, inaccuracy: 0.05, mistake: 0.12 } as const

export const GRADE_LABELS: Record<Grade, string> = {
  best: 'Best',
  good: 'Good',
  inaccuracy: 'Inaccuracy',
  mistake: 'Mistake',
  blunder: 'Blunder',
  decided: 'Decided',
  forced: 'Last card',
}

/** A position to analyse, from the player's seat, right after the prize was revealed. */
export interface ReviewPosition {
  readonly round: number
  readonly position: SearchPosition
  /** The match was already decided, so the bid couldn't matter. */
  readonly decided: boolean
}

export interface RoundReview {
  readonly round: number
  readonly prize: Rank
  readonly pot: number
  readonly bid: Rank
  readonly grade: Grade
  /** Win chance the bid gave away against best play (0 for ungraded rounds). */
  readonly loss: number
  /** Best play's bids, likeliest first (at most three). Empty for ungraded rounds. */
  readonly better: readonly Rank[]
  /** Where the bid sat against best play's bids: below them all, above them all, or between. */
  readonly direction: 'low' | 'high' | 'between' | null
}

/** The position the player faced, the way the search sees it (with the prize order in an open-hand game, plan 6.7). */
export function playerPosition(state: MatchState): SearchPosition {
  if (state.phase !== 'awaiting_bid' || state.currentPrize === null) throw new Error('The match has no round to analyse.')
  return {
    ...(state.prizeOrder === 'open' ? { order: [...state.remainingPrizes] } : {}),
    round: state.round,
    own: [...state.remainingHumanBids],
    rival: [...state.remainingBotBids],
    unrevealed: [...state.remainingPrizes],
    prize: state.currentPrize,
    carried: state.carriedPot,
    ownScore: state.humanScore,
    rivalScore: state.botScore,
  }
}

/** Replay a finished (or partly played) match from its seed and return the position before every round played. */
export function reviewPositions(match: MatchState): ReviewPosition[] {
  let state = startMatch(match.seed, match.deckSize, match.tieRule, match.prizeOrder)
  const positions: ReviewPosition[] = []
  for (const round of match.history) {
    positions.push({ round: state.round, position: playerPosition(state), decided: matchOutlook(state.humanScore, state.botScore, state.deckSize, discardedPoints(state.history)) !== 'open' })
    state = applyBidPair(state, round.humanBid, round.botBid)
  }
  return positions
}

/** Whether a round's bid needs the coach at all (decided rounds and the last card are not graded). */
export function needsAnalysis(position: ReviewPosition): boolean {
  return !position.decided && position.position.own.length > 1
}

export function gradeFor(loss: number): Grade {
  if (loss < GRADE_LIMITS.best) return 'best'
  if (loss < GRADE_LIMITS.good) return 'good'
  if (loss < GRADE_LIMITS.inaccuracy) return 'inaccuracy'
  if (loss < GRADE_LIMITS.mistake) return 'mistake'
  return 'blunder'
}

/** Best play's bids worth naming: those it plays at least 10% of the time, likeliest first, at most three. */
export function suggestedBids(analysis: PositionAnalysis, limit = 3): { rank: Rank; share: number }[] {
  const options = analysis.cards.map((rank, index) => ({ rank, share: analysis.best[index] }))
  const named = options.filter((option) => option.share >= 0.1).sort((a, b) => b.share - a.share || a.rank - b.rank)
  if (named.length > 0) return named.slice(0, limit)
  // A thinly spread mix: fall back to the single likeliest bid.
  return [...options].sort((a, b) => b.share - a.share || a.rank - b.rank).slice(0, 1)
}

/** Grade one played round. `analysis` is required unless the round is decided or forced. */
export function reviewRound(result: RoundResult, position: ReviewPosition, analysis: PositionAnalysis | null): RoundReview {
  const base = { round: result.round, prize: result.prize, pot: result.potValue, bid: result.humanBid }
  if (position.position.own.length === 1) return { ...base, grade: 'forced', loss: 0, better: [], direction: null }
  if (position.decided) return { ...base, grade: 'decided', loss: 0, better: [], direction: null }
  if (!analysis) throw new Error(`Round ${result.round} has no analysis.`)
  const index = analysis.cards.indexOf(result.humanBid)
  if (index === -1) throw new Error(`The analysis of round ${result.round} does not include the bid.`)
  const loss = Math.max(0, Math.max(...analysis.bidValues) - analysis.bidValues[index])
  const grade = gradeFor(loss)
  const better = suggestedBids(analysis).map((option) => option.rank)
  // Name a direction only when the bid really missed; a good bid outside the named few is just another fine option.
  let direction: RoundReview['direction'] = null
  if (grade !== 'best' && grade !== 'good') {
    const support = analysis.cards.filter((_, i) => analysis.best[i] >= 0.05)
    if (support.length > 0) direction = result.humanBid < support[0] ? 'low' : result.humanBid > support[support.length - 1] ? 'high' : 'between'
  }
  return { ...base, grade, loss, better: grade === 'best' ? [] : better, direction }
}

/** The biggest mistakes, worst first: at most `count`, and only bids that gave away at least an inaccuracy's worth. */
export function biggestMistakes(reviews: readonly RoundReview[], count = 3): RoundReview[] {
  return reviews
    .filter((review) => review.loss >= GRADE_LIMITS.good)
    .sort((a, b) => b.loss - a.loss || a.round - b.round)
    .slice(0, count)
}

/** How many graded bids got each grade. */
export function gradeCounts(reviews: readonly RoundReview[]): Record<Grade, number> {
  const counts: Record<Grade, number> = { best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0, decided: 0, forced: 0 }
  for (const review of reviews) counts[review.grade] += 1
  return counts
}
