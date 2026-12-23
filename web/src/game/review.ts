/**
 * The review of a finished match (plan P8.3): turns the coach's analysis of each bid
 * (`bot/analysis.ts`, run in the worker) into one grade, and into the few numbers that explain it.
 *
 * A bid is only called an error if another card was clearly better in both of the coach's measures:
 * against perfect play, and against what the rival could be expected to bid from the cards it had
 * played so far. A sound bid is never an error because of something the player couldn't know, and a
 * bid that read the rival well is never one because perfect play wouldn't make it.
 *
 * Most weak play has few such errors: it loses because the next card is easy to guess, or because it
 * doesn't guess the rival's. So the review also has `missedReads` and `readPattern`.
 */
import type { BidAnalysis, PositionAnalysis } from '../bot/analysis'
import type { SearchPosition } from '../bot/search'
import { bidLoss, SMALLEST_ERROR } from './bidLoss'
import { dealOf, replayRound, type MatchState, type Rank, type RoundResult } from './engine'
import { encodeBotObservation, type ObservationVersion } from './observation'
import { discardedPoints, matchOutlook } from './table'

/**
 * `decided` rounds came after the match could no longer turn, and `forced` is the last round, where
 * only one card is left; neither is graded.
 */
export type Grade = 'good' | 'inaccuracy' | 'mistake' | 'blunder' | 'decided' | 'forced'

/**
 * From this much of the chance to win given away, a bid gets each grade. Less is Good.
 */
export const GRADE_LIMITS = { inaccuracy: SMALLEST_ERROR, mistake: 0.06, blunder: 0.12 } as const

/**
 * A read is worth a mention from round 4, if one card was more likely than not and knowing it gained
 * enough. In simulated matches the named card then really was better 93% of the time (`coach-v4`).
 * Sable and Echo change how they bid as they read the player, so their bids aren't read this way.
 */
export const READ_FROM_ROUND = 4
export const READ_LIMIT = 0.06
const READ_SHARE = 0.5

/**
 * The player was easy to read if the evidence says that their cards follow the prizes, and enough of
 * them could be guessed outright. With fewer than `PATTERN_CARDS` in hand anyone can be guessed.
 */
const PATTERN_CARDS = 4
const EASY_FOLLOWS = 0.9
const EASY_GUESSED = 0.4

export const GRADE_LABELS: Record<Grade, string> = {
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

/** What the coach has to say about an error. */
export interface BidError {
  /** The card that was better. */
  readonly better: Rank
  /** The chance to win with that card, and with the bid. */
  readonly from: number
  readonly to: number
  /** What the rival could be expected to bid, lowest first: the cards that make up most of it. Empty when it could be almost anything. */
  readonly expected: readonly Rank[]
  /** How often the better card and the bid could be expected to take the prize. */
  readonly betterTakes: number
  readonly bidTakes: number
}

/** A sound bid where the rival's earlier bids pointed to a better card. */
export interface MissedRead {
  readonly card: Rank
  /** The chance to win with the bid, and with that card, if the rival went on as it had. */
  readonly from: number
  readonly to: number
  /** The card the rival was likely to bid. */
  readonly expected: Rank
}

export interface RoundReview {
  readonly round: number
  readonly prize: Rank
  readonly pot: number
  readonly bid: Rank
  readonly grade: Grade
  /** How much of the chance to win the bid gave away: 0 when nothing was better, or for an ungraded round. */
  readonly loss: number
  /** Only for an inaccuracy, a mistake or a blunder. */
  readonly error: BidError | null
  /** Only for a Good bid. */
  readonly missed: MissedRead | null
  /** Whether the bid was the card to expect from the bids before it; null when that says nothing: in round 1, near the end and for an ungraded round. */
  readonly guessed: boolean | null
  /** How sure it was after this bid that the player's cards follow the prizes; null for an ungraded round. */
  readonly follows: number | null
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

/** Replay a finished (or partly played) match from its deal and return the position before every round played. */
export function reviewPositions(match: MatchState): ReviewPosition[] {
  let state = dealOf(match)
  const positions: ReviewPosition[] = []
  while (state.history.length < match.history.length) {
    positions.push({ round: state.round, position: playerPosition(state), decided: matchOutlook(state.humanScore, state.botScore, state.deckSize, discardedPoints(state.history)) !== 'open' })
    state = replayRound(state, match)
  }
  return positions
}

/**
 * Every round played as the bot saw it, to bring Sable or Echo up to date with a resumed match
 * (`followRounds`). `version` is the observation version the bot's model reads.
 */
export function rivalRounds(match: MatchState, version: ObservationVersion): { observation: number[]; legalRanks: Rank[] }[] {
  let state = dealOf(match)
  const rounds: { observation: number[]; legalRanks: Rank[] }[] = []
  while (state.history.length < match.history.length) {
    rounds.push({ observation: Array.from(encodeBotObservation(state, version)), legalRanks: [...state.remainingBotBids] })
    state = replayRound(state, match)
  }
  return rounds
}

/** Whether a round's bid needs the coach at all (decided rounds and the last card are not graded). */
export function needsAnalysis(position: ReviewPosition): boolean {
  return !position.decided && position.position.own.length > 1
}

export function gradeFor(loss: number): Grade {
  if (loss < GRADE_LIMITS.inaccuracy) return 'good'
  if (loss < GRADE_LIMITS.mistake) return 'inaccuracy'
  return loss < GRADE_LIMITS.blunder ? 'mistake' : 'blunder'
}

/** Best play's bids worth naming: those it plays at least 10% of the time, likeliest first, at most three. */
export function suggestedBids(analysis: PositionAnalysis, limit = 3): { rank: Rank; share: number }[] {
  const options = analysis.cards.map((rank, index) => ({ rank, share: analysis.best[index] }))
  const named = options.filter((option) => option.share >= 0.1).sort((a, b) => b.share - a.share || a.rank - b.rank)
  if (named.length > 0) return named.slice(0, limit)
  // A thinly spread mix: fall back to the single likeliest bid.
  return [...options].sort((a, b) => b.share - a.share || a.rank - b.rank).slice(0, 1)
}

/** The rival's likely bids: the likeliest cards that together make up 60% of its mix, if four or fewer do. */
function likelyBids(analysis: BidAnalysis): Rank[] {
  const options = analysis.rivalCards.map((rank, index) => ({ rank, share: analysis.rivalMix[index] })).sort((a, b) => b.share - a.share)
  const named: Rank[] = []
  let total = 0
  for (const { rank, share } of options) {
    if (total >= 0.6) break
    named.push(rank)
    total += share
  }
  return named.length <= 4 ? named.sort((a, b) => a - b) : []
}

function takes(analysis: BidAnalysis, card: Rank): number {
  return analysis.rivalCards.reduce((sum, rank, index) => sum + (rank < card ? analysis.rivalMix[index] : 0), 0)
}

/** Grade one round. `analysis` is required unless the round is decided or forced. */
export function reviewRound(result: RoundResult, position: ReviewPosition, analysis: BidAnalysis | null): RoundReview {
  const base = { round: result.round, prize: result.prize, pot: result.potValue, bid: result.humanBid }
  const ungraded = { loss: 0, error: null, missed: null, guessed: null, follows: null }
  if (position.position.own.length === 1) return { ...base, grade: 'forced', ...ungraded }
  if (position.decided) return { ...base, grade: 'decided', ...ungraded }
  if (!analysis) throw new Error(`Round ${result.round} has no analysis.`)
  const { perfect, expected, better } = analysis
  // The kinder of the two measures decides, and its numbers are the ones shown.
  const measure = perfect.better - perfect.bid < expected.better - expected.bid ? perfect : expected
  const loss = bidLoss(analysis)
  const grade = gradeFor(loss)
  const likely = likelyBids(analysis)
  const share = Math.max(...analysis.rivalMix)
  const read = grade === 'good' && result.round >= READ_FROM_ROUND && share >= READ_SHARE && analysis.replyChance - expected.bid >= READ_LIMIT
  return {
    ...base,
    grade,
    loss,
    error: grade === 'good' ? null : {
      better,
      from: measure.better,
      to: measure.bid,
      expected: likely,
      betterTakes: takes(analysis, better),
      bidTakes: takes(analysis, result.humanBid),
    },
    missed: read ? { card: analysis.reply, from: expected.bid, to: analysis.replyChance, expected: analysis.rivalCards[analysis.rivalMix.indexOf(share)] } : null,
    guessed: result.round === 1 || position.position.own.length < PATTERN_CARDS ? null : analysis.guess === result.humanBid,
    follows: analysis.follows,
  }
}

/** The bids that weren't good, the costliest first. */
export function bidErrors(reviews: readonly RoundReview[]): (RoundReview & { readonly error: BidError })[] {
  return reviews
    .filter((review): review is RoundReview & { readonly error: BidError } => review.error !== null)
    .sort((a, b) => b.loss - a.loss || a.round - b.round)
}

/** The reads that would have gained the most, in the order of the match. */
export function missedReads(reviews: readonly RoundReview[], limit = 3): (RoundReview & { readonly missed: MissedRead })[] {
  return reviews
    .filter((review): review is RoundReview & { readonly missed: MissedRead } => review.missed !== null)
    .sort((a, b) => (b.missed.to - b.missed.from) - (a.missed.to - a.missed.from) || a.round - b.round)
    .slice(0, limit)
    .sort((a, b) => a.round - b.round)
}

/** How often the player's card was the one to expect. */
export interface Pattern {
  readonly guessed: number
  readonly rounds: number
  readonly easy: boolean
  /** Bids within one of the prize, of all the graded ones. */
  readonly nearPrize: number
  readonly bids: number
}

/** Null when there were too few bids to tell. */
export function readPattern(reviews: readonly RoundReview[]): Pattern | null {
  const graded = reviews.filter((review) => review.grade !== 'forced' && review.grade !== 'decided')
  const judged = graded.filter((review) => review.guessed !== null)
  if (judged.length < 4) return null
  const guessed = judged.filter((review) => review.guessed).length
  const easy = (graded.at(-1)?.follows ?? 0) >= EASY_FOLLOWS && guessed >= EASY_GUESSED * judged.length
  return { guessed, rounds: judged.length, easy, nearPrize: graded.filter((review) => Math.abs(review.bid - review.prize) <= 1).length, bids: graded.length }
}

/** How many bids got each grade. */
export function gradeCounts(reviews: readonly RoundReview[]): Record<Grade, number> {
  const counts: Record<Grade, number> = { good: 0, inaccuracy: 0, mistake: 0, blunder: 0, decided: 0, forced: 0 }
  for (const review of reviews) counts[review.grade] += 1
  return counts
}
