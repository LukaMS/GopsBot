/**
 * How readable the player was (plan 6.15). The Expert and Echo keep a running model of the player:
 * a posterior over ways of bidding (`OpponentModel` in `bot/exploit.ts`), updated after every bid.
 * The coach's replay returns that posterior, summed by family, as it stood at each of the rival's
 * bids. This turns it into what the model concluded and the round by which it had.
 *
 * It reports the model's view, nothing more: a "read" is the model being at least `READ_SHARE` sure
 * of one kind of bidder and staying that sure to its last bid.
 */
import type { Belief } from '../bot/exploit'
import { applyBidPair, startMatch, type MatchState } from './engine'

/**
 * What the model can take the player for:
 *
 * - `matcher`: bids that follow the prize. The model's face-value matchers (a card near the prize's
 *   value) and rank matchers (the lowest card for the lowest prize left) are one kind here: for a
 *   player who bids the prize itself they predict the same cards.
 * - `random`: no link between the card and the prize.
 * - `balanced`: the equilibrium mix, which leaves nothing to aim at.
 * - `habit`: the player's own bidding in earlier matches, as Echo learned it.
 */
export const READ_KINDS = ['matcher', 'random', 'balanced', 'habit'] as const
export type ReadKind = (typeof READ_KINDS)[number]

/** The model has read the player once it puts this much on one kind and keeps it there. */
export const READ_SHARE = 0.9

/** The model's posterior by kind. */
export function readShares(belief: Belief): Record<ReadKind, number> {
  return { matcher: belief.value + belief.rank, random: belief.uniform, balanced: belief.equilibrium, habit: belief.habit }
}

export interface PlayerRead {
  /** What the model settled on, or null when it never held one kind at `READ_SHARE` through its last bid. */
  readonly kind: ReadKind | null
  /**
   * The round by which it had settled: its bid in that round was already made on the read, which then
   * held to the end. Round 1 means it came into the match with it (Echo). Null without a read.
   */
  readonly round: number | null
  /** The likeliest kind at the model's last bid (the read, when there is one), and the model's weight on it. */
  readonly leaning: ReadKind
  readonly share: number
  /** The player's bids with more than one card in hand, and how many were within one of the prize. */
  readonly bids: number
  readonly nearPrize: number
}

/**
 * What the rival's model made of the player. `beliefs` has one entry per round played: the model's
 * posterior when the rival bid in that round, so after the player's bids in the rounds before it.
 * Null when there are none (a rival that keeps no model, or no round played).
 */
export function readPlayer(beliefs: readonly Belief[] | null, match: MatchState): PlayerRead | null {
  if (!beliefs || beliefs.length === 0 || beliefs.length !== match.history.length) return null
  const shares = beliefs.map(readShares)
  const last = shares[shares.length - 1]
  const leaning = READ_KINDS.reduce((best, kind) => (last[kind] > last[best] ? kind : best))
  let round: number | null = null
  if (last[leaning] >= READ_SHARE) {
    let first = shares.length - 1
    while (first > 0 && shares[first - 1][leaning] >= READ_SHARE) first -= 1
    round = first + 1
  }
  let state = startMatch(match.seed, match.deckSize, match.tieRule, match.prizeOrder)
  let bids = 0
  let nearPrize = 0
  for (const played of match.history) {
    if (state.remainingHumanBids.length > 1) {
      bids += 1
      if (Math.abs(played.humanBid - played.prize) <= 1) nearPrize += 1
    }
    state = applyBidPair(state, played.humanBid, played.botBid)
  }
  return { kind: round === null ? null : leaning, round, leaning, share: last[leaning], bids, nearPrize }
}
