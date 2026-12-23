import { type Difficulty, type RoundResult } from './engine'

/** Cumulative scores after each round, starting from 0–0 before round 1. */
export function scoreSeries(history: readonly RoundResult[]): { readonly human: readonly number[]; readonly bot: readonly number[] } {
  return {
    human: [0, ...history.map((round) => round.humanScore)],
    bot: [0, ...history.map((round) => round.botScore)],
  }
}

export interface KeyMoments {
  /** The largest pot that was won, and who took it. */
  readonly biggestPot: RoundResult | null
  /** The round the player won with the widest gap over the bot's card (at least 3 ranks). */
  readonly mostWasteful: RoundResult | null
  /** The longest run of carried ties, if a tie carried (under "ties discard" none do). */
  readonly longestCarry: { readonly from: number; readonly to: number; readonly pot: number; readonly takenBy: 'human' | 'bot' | null } | null
}

/** Pick the moments worth looking back at from a finished match. */
export function keyMoments(history: readonly RoundResult[]): KeyMoments {
  let biggestPot: RoundResult | null = null
  let mostWasteful: RoundResult | null = null
  let longestCarry: KeyMoments['longestCarry'] = null
  let runStart = 0
  for (const round of history) {
    if (round.winner !== 'tie' && (biggestPot === null || round.awarded > biggestPot.awarded)) biggestPot = round
    if (round.winner === 'human') {
      const gap = round.humanBid - round.botBid
      const best = mostWasteful === null ? 2 : mostWasteful.humanBid - mostWasteful.botBid
      // Prefer the wider gap; on equal gaps the one that bought the smaller pot.
      if (gap > best || (gap === best && mostWasteful !== null && round.potValue < mostWasteful.potValue)) mostWasteful = round
    }
    if (round.winner === 'tie' && round.carriedAfter > 0) {
      if (runStart === 0) runStart = round.round
      const length = round.round - runStart + 1
      const best = longestCarry ? longestCarry.to - longestCarry.from + 1 : 0
      if (length > best) longestCarry = { from: runStart, to: round.round, pot: round.carriedAfter, takenBy: null }
    } else {
      runStart = 0
    }
  }
  if (longestCarry) {
    const next = history.find((round) => round.round === longestCarry!.to + 1)
    if (next && next.winner !== 'tie') longestCarry = { ...longestCarry, takenBy: next.winner }
  }
  return { biggestPot, mostWasteful, longestCarry }
}

/** The ladder, then Echo, who is the next challenge after beating Sable (plan 6.5). */
export const TIER_ORDER: readonly Difficulty[] = ['beginner', 'casual', 'skilled', 'expert', 'adaptive']

/** The tier after this one, or null at the end. */
export function nextTier(difficulty: Difficulty): Difficulty | null {
  const index = TIER_ORDER.indexOf(difficulty)
  return index < 0 ? null : TIER_ORDER[index + 1] ?? null
}

/** The plain-language outcome of one round, from the player's side. */
export function roundOutcome(round: RoundResult, rival: string): string {
  if (round.winner === 'tie') return round.carriedAfter > 0 ? `Tie · ${round.carriedAfter} carried` : `Tie · ${round.potValue} discarded`
  return `${round.winner === 'human' ? 'You' : rival} +${round.awarded}`
}
