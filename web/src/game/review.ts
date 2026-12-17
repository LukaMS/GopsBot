/**
 * The post-game review (plans 6.1 and 6.14): turns the coach's analysis of each position
 * (`bot/analysis.ts`, run in the worker) into a grade for each of the player's bids and the few
 * worth a look.
 *
 * A bid is graded against the mix the rival actually played in that round. The same bid's loss
 * against perfect play is kept beside it: it separates an outright error from a sound bid that
 * missed a chance this rival was offering.
 */
import type { PositionAnalysis, RivalAnalysis } from '../bot/analysis'
import type { SearchPosition } from '../bot/search'
import { applyBidPair, startMatch, type MatchState, type Rank, type RoundResult } from './engine'
import { encodeBotObservation, type ObservationVersion } from './observation'
import { discardedPoints, matchOutlook } from './table'

/**
 * How a bid compares with the best one. Against the rival's mix a bid is an error (`inaccuracy`,
 * `mistake`, `blunder`) only if it was unsound against perfect play too. A sound bid that still
 * cost a Mistake's worth or more is `missed`, a missed chance against this rival, and one that cost
 * less is `good`. `decided` rounds came after the result was already settled, and `forced` is the
 * last round, where only one card is left; neither is graded.
 */
export type Grade = 'best' | 'good' | 'inaccuracy' | 'missed' | 'mistake' | 'blunder' | 'decided' | 'forced'

/** Win chance a bid may give away (expected match score, 0.01 = 1 point) and still get each grade. */
export const GRADE_LIMITS = { best: 0.005, good: 0.02, inaccuracy: 0.05, mistake: 0.12 } as const

/**
 * A bid that gives away less than this against perfect play is sound: whatever it cost against the
 * rival's own mix, it was not an error.
 */
export const SOUND_LIMIT = GRADE_LIMITS.good

/**
 * A round is flat when at least this share of the hand was as good as the best card (within the
 * Best limit of it): there was little to choose, so a Best there says little (plan 6.15).
 */
export const FLAT_SHARE = 2 / 3

export const GRADE_LABELS: Record<Grade, string> = {
  best: 'Best',
  good: 'Good',
  inaccuracy: 'Inaccuracy',
  missed: 'Missed chance',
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

/** What the rival was doing in a round, and what that made of the player's bid and of the best reply. */
export interface RivalRead {
  /** The rival's likeliest bids here, likeliest first: at most three, each at least 15% of its mix. */
  readonly likely: ReadonlyArray<{ readonly rank: Rank; readonly share: number }>
  /** The best reply to the rival's mix. */
  readonly reply: Rank
  /** How often the best reply takes the pot against that mix, and how often it ties. */
  readonly replyTakes: number
  readonly replyTies: number
  /** The same for the bid the player made. */
  readonly bidTakes: number
  readonly bidTies: number
}

export interface RoundReview {
  readonly round: number
  readonly prize: Rank
  readonly pot: number
  readonly bid: Rank
  readonly grade: Grade
  /** What the grade measures: the mix the rival actually played, or perfect play when that mix isn't known. Null for ungraded rounds. */
  readonly versus: 'rival' | 'perfect' | null
  /** Win chance the bid gave away on that measure (0 for ungraded rounds). */
  readonly loss: number
  /** Win chance the bid gave away against perfect play, and its grade on that measure alone. */
  readonly perfectLoss: number
  readonly perfectGrade: Grade
  /** The bids that did best on the grade's measure, best first (at most three). Empty for ungraded rounds and Best bids. */
  readonly better: readonly Rank[]
  /** Where the bid sat against those bids: below them all, above them all, or between. */
  readonly direction: 'low' | 'high' | 'between' | null
  /** Against the rival's mix: what the rival was likely to bid and what it meant for the pot. */
  readonly read: RivalRead | null
  /** Cards in the hand, and how many of them were as good as the best one: within the Best limit of it on the grade's measure (0 for ungraded rounds). */
  readonly options: number
  readonly fine: number
  /** Most of the hand was fine (`FLAT_SHARE`), so the round offered little choice. */
  readonly flat: boolean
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

/**
 * Every round played as the bot saw it, for replaying the match through its engine: the coach reads
 * the rival's mix this way (`replayMixes`), and a resumed match brings the Expert or Echo up to date
 * (`followRounds`). `version` is the observation version the bot's model reads.
 */
export function rivalRounds(match: MatchState, version: ObservationVersion): { observation: number[]; legalRanks: Rank[] }[] {
  let state = startMatch(match.seed, match.deckSize, match.tieRule, match.prizeOrder)
  const rounds: { observation: number[]; legalRanks: Rank[] }[] = []
  for (const round of match.history) {
    rounds.push({ observation: Array.from(encodeBotObservation(state, version)), legalRanks: [...state.remainingBotBids] })
    state = applyBidPair(state, round.humanBid, round.botBid)
  }
  return rounds
}

/** Whether a round's bid needs the coach at all (decided rounds and the last card are not graded). */
export function needsAnalysis(position: ReviewPosition): boolean {
  return !position.decided && position.position.own.length > 1
}

/**
 * The grade for a loss. With `perfectLoss` the loss is against the rival's mix, and a bid that was
 * sound against perfect play is never an error: up to an Inaccuracy's worth it is Good, and beyond
 * that a missed chance.
 */
export function gradeFor(loss: number, perfectLoss?: number): Grade {
  const sound = perfectLoss !== undefined && perfectLoss < SOUND_LIMIT
  if (loss < GRADE_LIMITS.best) return 'best'
  if (loss < GRADE_LIMITS.good) return 'good'
  if (loss < GRADE_LIMITS.inaccuracy) return sound ? 'good' : 'inaccuracy'
  if (sound) return 'missed'
  if (loss < GRADE_LIMITS.mistake) return 'mistake'
  return 'blunder'
}

/** Whether a grade is at Mistake level or worse: the bid cost at least `GRADE_LIMITS.inaccuracy`, whatever it is called. */
export function isCostly(grade: Grade): boolean {
  return grade === 'missed' || grade === 'mistake' || grade === 'blunder'
}

/** Best play's bids worth naming: those it plays at least 10% of the time, likeliest first, at most three. */
export function suggestedBids(analysis: PositionAnalysis, limit = 3): { rank: Rank; share: number }[] {
  const options = analysis.cards.map((rank, index) => ({ rank, share: analysis.best[index] }))
  const named = options.filter((option) => option.share >= 0.1).sort((a, b) => b.share - a.share || a.rank - b.rank)
  if (named.length > 0) return named.slice(0, limit)
  // A thinly spread mix: fall back to the single likeliest bid.
  return [...options].sort((a, b) => b.share - a.share || a.rank - b.rank).slice(0, 1)
}

/** The replies that do best against the rival's mix: the top one and any within a Best bid's margin of it, best first. */
export function bestReplies(rival: RivalAnalysis, cards: readonly Rank[], limit = 3): Rank[] {
  const top = Math.max(...rival.bidValues)
  return cards
    .map((rank, index) => ({ rank, value: rival.bidValues[index] }))
    .filter((option) => top - option.value < GRADE_LIMITS.best)
    .sort((a, b) => b.value - a.value || a.rank - b.rank)
    .slice(0, limit)
    .map((option) => option.rank)
}

/** How often `bid` takes the pot against the rival's mix, and how often it ties. */
function potOdds(rival: RivalAnalysis, bid: Rank): { takes: number; ties: number } {
  let takes = 0
  let ties = 0
  rival.cards.forEach((card, index) => {
    if (card < bid) takes += rival.mix[index]
    else if (card === bid) ties += rival.mix[index]
  })
  return { takes, ties }
}

function readRival(rival: RivalAnalysis, bid: Rank, reply: Rank): RivalRead {
  const likely = rival.cards
    .map((rank, index) => ({ rank, share: rival.mix[index] }))
    .filter((option) => option.share >= 0.15)
    .sort((a, b) => b.share - a.share || a.rank - b.rank)
    .slice(0, 3)
  const replyOdds = potOdds(rival, reply)
  const bidOdds = potOdds(rival, bid)
  return { likely, reply, replyTakes: replyOdds.takes, replyTies: replyOdds.ties, bidTakes: bidOdds.takes, bidTies: bidOdds.ties }
}

/** How much choice a round offered: the cards within the Best limit of the best one, out of the hand. */
function choiceOf(bidValues: readonly number[]): { fine: number; flat: boolean } {
  const top = Math.max(...bidValues)
  const fine = bidValues.filter((value) => top - value < GRADE_LIMITS.best).length
  return { fine, flat: fine >= FLAT_SHARE * bidValues.length - 1e-9 }
}

/** Where a bid sits against the named bids: below them all, above them all, or between. */
function directionOf(bid: Rank, named: readonly Rank[]): RoundReview['direction'] {
  if (named.length === 0) return null
  return bid < Math.min(...named) ? 'low' : bid > Math.max(...named) ? 'high' : 'between'
}

/**
 * Grade one played round. `analysis` is required unless the round is decided or forced. When it
 * carries the rival's mix the bid is graded against that mix; otherwise against perfect play.
 */
export function reviewRound(result: RoundResult, position: ReviewPosition, analysis: PositionAnalysis | null): RoundReview {
  const base = { round: result.round, prize: result.prize, pot: result.potValue, bid: result.humanBid, options: position.position.own.length }
  const ungraded = { versus: null, loss: 0, perfectLoss: 0, better: [], direction: null, read: null, fine: 0, flat: false } as const
  if (position.position.own.length === 1) return { ...base, grade: 'forced', perfectGrade: 'forced', ...ungraded }
  if (position.decided) return { ...base, grade: 'decided', perfectGrade: 'decided', ...ungraded }
  if (!analysis) throw new Error(`Round ${result.round} has no analysis.`)
  const index = analysis.cards.indexOf(result.humanBid)
  if (index === -1) throw new Error(`The analysis of round ${result.round} does not include the bid.`)
  const perfectLoss = Math.max(0, Math.max(...analysis.bidValues) - analysis.bidValues[index])
  const perfectGrade = gradeFor(perfectLoss)
  const rival = analysis.rival
  if (!rival) {
    // Name a direction only when the bid really missed; a good bid outside the named few is just another fine option.
    const missed = perfectGrade !== 'best' && perfectGrade !== 'good'
    const support = analysis.cards.filter((_, i) => analysis.best[i] >= 0.05)
    return {
      ...base,
      grade: perfectGrade,
      perfectGrade,
      versus: 'perfect',
      loss: perfectLoss,
      perfectLoss,
      better: perfectGrade === 'best' ? [] : suggestedBids(analysis).map((option) => option.rank),
      direction: missed ? directionOf(result.humanBid, support) : null,
      read: null,
      ...choiceOf(analysis.bidValues),
    }
  }
  const loss = Math.max(0, Math.max(...rival.bidValues) - rival.bidValues[index])
  const grade = gradeFor(loss, perfectLoss)
  const replies = bestReplies(rival, analysis.cards)
  const fine = grade === 'best' || grade === 'good'
  return {
    ...base,
    grade,
    perfectGrade,
    versus: 'rival',
    loss,
    perfectLoss,
    better: grade === 'best' ? [] : replies,
    direction: fine ? null : directionOf(result.humanBid, replies),
    read: readRival(rival, result.humanBid, replies[0]),
    ...choiceOf(rival.bidValues),
  }
}

/**
 * A Best in a flat round: the bid was one of the many cards that were as good as each other. The
 * headline counts leave these out, so they count only rounds with a real choice. A bid that missed
 * in a flat round keeps its grade: it was one of the few cards that weren't fine.
 */
export function isFlatBest(review: RoundReview): boolean {
  return review.flat && review.grade === 'best'
}

/** The costliest bids, worst first: at most `count`, and only errors and missed chances. */
export function costliestBids(reviews: readonly RoundReview[], count = 3): RoundReview[] {
  return reviews
    .filter((review) => review.grade === 'inaccuracy' || isCostly(review.grade))
    .sort((a, b) => b.loss - a.loss || a.round - b.round)
    .slice(0, count)
}

const NO_GRADES: Record<Grade, number> = { best: 0, good: 0, inaccuracy: 0, missed: 0, mistake: 0, blunder: 0, decided: 0, forced: 0 }

/** How many bids got each grade. */
export function gradeCounts(reviews: readonly RoundReview[]): Record<Grade, number> {
  const counts = { ...NO_GRADES }
  for (const review of reviews) counts[review.grade] += 1
  return counts
}

/**
 * The headline counts: each grade over the rounds with a real choice, and the Bests in flat rounds
 * (`isFlatBest`) counted apart.
 */
export function choiceCounts(reviews: readonly RoundReview[]): { counts: Record<Grade, number>; flat: number } {
  const real = reviews.filter((review) => !isFlatBest(review))
  return { counts: gradeCounts(real), flat: reviews.length - real.length }
}

/** The same count on the perfect-play measure alone. */
export function perfectGradeCounts(reviews: readonly RoundReview[]): Record<Grade, number> {
  const counts = { ...NO_GRADES }
  for (const review of reviews) counts[review.perfectGrade] += 1
  return counts
}
