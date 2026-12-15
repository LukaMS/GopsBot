/**
 * Your bidding habits (plan 6.5). Every saved match keeps its seed and bids, so the rounds can be
 * replayed through the rules engine to see what you held and what was at stake each time you bid.
 * Echo (the adaptive rival, `bot/adaptive.ts`) learns from these bids, and the record shows a
 * summary of them.
 */
import { applyBidPair, RANKS, startMatch, type MatchState, type Rank } from './engine'
import { matchOutlook } from './table'

/** One of the player's bids, with what they could see when they made it. */
export interface PlayerBid {
  /** The player's cards before the bid, ascending. */
  readonly hand: readonly Rank[]
  readonly prize: Rank
  /** Points carried into this round by ties. */
  readonly carried: number
  /** Prizes still face down, not counting this round's. */
  readonly unrevealed: readonly Rank[]
  readonly bid: Rank
  /** How much the bid counts when learning: older matches count less. */
  readonly weight: number
}

/** The part of a saved match the habits need. */
export interface BidRecord {
  readonly seed?: number
  readonly bids?: ReadonlyArray<readonly [Rank, Rank]>
}

/** Only the latest matches are studied, so a player who changes style is followed. */
export const PROFILE_MATCHES = 50
/** Each match back counts this much less than the one after it. */
export const PROFILE_DECAY = 0.95

function usableMatches(matches: readonly BidRecord[]): BidRecord[] {
  return matches.filter((match) => match.seed !== undefined && match.bids !== undefined && match.bids.length > 0).slice(0, PROFILE_MATCHES)
}

/** How many saved matches Echo studies: the latest `PROFILE_MATCHES` that kept their bids. */
export function studiedMatches(matches: readonly BidRecord[]): number {
  return usableMatches(matches).length
}

/**
 * The bids that say something about the player's style, from the latest `PROFILE_MATCHES`
 * matches that kept their bids (newest first, as `PlayerData.matches` is), returned oldest first.
 * The last card is forced and rounds after a clinch don't matter, so neither is included.
 */
export function playerBids(matches: readonly BidRecord[]): PlayerBid[] {
  const usable = usableMatches(matches)
  const result: PlayerBid[] = []
  for (let age = usable.length - 1; age >= 0; age -= 1) {
    const match = usable[age]
    const weight = PROFILE_DECAY ** age
    try {
      let state: MatchState = startMatch(match.seed!)
      const bids: PlayerBid[] = []
      for (const [human, bot] of match.bids!) {
        if (state.phase !== 'awaiting_bid' || state.currentPrize === null) break
        if (state.remainingHumanBids.length > 1 && matchOutlook(state.humanScore, state.botScore) === 'open') {
          bids.push({
            hand: [...state.remainingHumanBids].sort((a, b) => a - b),
            prize: state.currentPrize,
            carried: state.carriedPot,
            unrevealed: [...state.remainingPrizes].sort((a, b) => a - b),
            bid: human,
            weight,
          })
        }
        state = applyBidPair(state, human, bot)
      }
      result.push(...bids)
    } catch {
      // A record the rules engine rejects (edited storage) teaches nothing; skip it.
    }
  }
  return result
}

export interface PrizeTendency {
  readonly prize: Rank
  /** Bids made on this prize. */
  readonly count: number
  /** The average card bid, or null with no bids. */
  readonly mean: number | null
  readonly lowest: Rank | null
  readonly highest: Rank | null
}

export interface Tendencies {
  readonly bids: number
  readonly byPrize: readonly PrizeTendency[]
  /** Share of bids within one card of the prize. */
  readonly nearPrize: number
  /** Average of bid minus prize. */
  readonly meanOffset: number
  /** Share of bids on prizes of 4 or less that used one of the player's three lowest cards. */
  readonly lowOnSmall: number | null
}

/** Enough bids for the summary to say something (about two matches). */
export const MIN_TENDENCY_BIDS = 20

/** Bid against prize, over the bids `playerBids` returns. Every bid counts once here, whatever its age. */
export function tendencies(bids: readonly PlayerBid[]): Tendencies {
  const byPrize = RANKS.map((prize) => {
    const cards = bids.filter((bid) => bid.prize === prize).map((bid) => bid.bid)
    return {
      prize,
      count: cards.length,
      mean: cards.length > 0 ? cards.reduce((sum, card) => sum + card, 0) / cards.length : null,
      lowest: cards.length > 0 ? (Math.min(...cards) as Rank) : null,
      highest: cards.length > 0 ? (Math.max(...cards) as Rank) : null,
    }
  })
  const count = bids.length
  const small = bids.filter((bid) => bid.prize <= 4)
  return {
    bids: count,
    byPrize,
    nearPrize: count > 0 ? bids.filter((bid) => Math.abs(bid.bid - bid.prize) <= 1).length / count : 0,
    meanOffset: count > 0 ? bids.reduce((sum, bid) => sum + bid.bid - bid.prize, 0) / count : 0,
    lowOnSmall: small.length > 0 ? small.filter((bid) => bid.hand.indexOf(bid.bid) < 3).length / small.length : null,
  }
}
