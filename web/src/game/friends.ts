import { isDeckSize, isPrizeOrder, isTieRule, STANDARD_ORDER, STANDARD_TIES, FULL_DECK, type DeckSize, type MatchWinner, type PrizeOrder, type Rank, type TieRule } from './engine'
import { tally, type Tally } from './stats'
import { isValidName, matchId, otherSeat, type Seat } from '../net/protocol'
import type { GameResult } from '../net/session'

/**
 * A finished friend match in the record (plan P7.6). As in the rules engine, `human` is the player
 * whose browser this is and `bot` is the friend. These matches stay in a list of their own, because
 * the rating, achievements, tier stats, habits and Echo's lessons are all about playing the bots.
 */
export interface FriendMatchSummary {
  /** The room, which of its matches, and the deal, so that a room opened again never counts a match twice. */
  readonly id: string
  readonly playedAt: string
  /** The name the friend gave; empty if they gave none. */
  readonly friend: string
  readonly humanScore: number
  readonly botScore: number
  readonly result: MatchWinner
  /** How the match ended early: the loser resigned, or was gone and the winner claimed it. Absent when it was played out. */
  readonly by?: 'resign' | 'claim'
  readonly seed?: number
  /** Every round's bids: the player's, then the friend's. */
  readonly bids?: ReadonlyArray<readonly [Rank, Rank]>
  /** The rules, each absent where it is the standard one. */
  readonly deckSize?: DeckSize
  readonly tieRule?: TieRule
  readonly prizeOrder?: PrizeOrder
}

/** The record of one of a room's finished matches, from `seat`'s side. */
export function friendSummary(room: string, seat: Seat, friend: string, result: GameResult, now = new Date()): FriendMatchSummary {
  const { rules, outcome, seed } = result
  const host = seat === 'host'
  return {
    id: `${matchId(room, result.game)}:${seed}`,
    playedAt: now.toISOString(),
    friend: friend.trim(),
    humanScore: host ? result.hostScore : result.guestScore,
    botScore: host ? result.guestScore : result.hostScore,
    result: outcome.winner === 'draw' ? 'draw' : outcome.winner === seat ? 'human' : 'bot',
    ...(outcome.by === 'score' ? {} : { by: outcome.by }),
    seed,
    bids: result.bids.map((pair) => [pair[seat], pair[otherSeat(seat)]] as const),
    ...(rules.deckSize === FULL_DECK ? {} : { deckSize: rules.deckSize }),
    ...(rules.tieRule === STANDARD_TIES ? {} : { tieRule: rules.tieRule }),
    ...(rules.prizeOrder === STANDARD_ORDER ? {} : { prizeOrder: rules.prizeOrder }),
  }
}

export function isFriendMatchSummary(value: unknown): value is FriendMatchSummary {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<FriendMatchSummary>
  return typeof item.id === 'string' && typeof item.playedAt === 'string' && isValidName(item.friend)
    && (item.result === 'human' || item.result === 'bot' || item.result === 'draw')
    && Number.isFinite(item.humanScore) && Number.isFinite(item.botScore)
    && (item.by === undefined || item.by === 'resign' || item.by === 'claim')
    && (item.deckSize === undefined || isDeckSize(item.deckSize))
    && (item.tieRule === undefined || isTieRule(item.tieRule))
    && (item.prizeOrder === undefined || isPrizeOrder(item.prizeOrder))
}

export interface FriendRow extends Tally {
  /** The name as the friend last wrote it; empty for friends who gave none. */
  readonly name: string
  /** Wins and losses in matches that weren't played out: someone resigned, or was gone. */
  readonly earlyWins: number
  readonly earlyLosses: number
}

/**
 * The record against each friend, by name, whoever was played last first. A name is all there is to
 * tell friends apart, so capitals are ignored and two friends with one name share a row. `matches`
 * is newest first, as the storage keeps them.
 */
export function friendRows(matches: readonly FriendMatchSummary[]): FriendRow[] {
  const byName = new Map<string, FriendMatchSummary[]>()
  for (const match of matches) {
    const key = match.friend.trim().normalize('NFC').toLowerCase()
    byName.set(key, [...(byName.get(key) ?? []), match])
  }
  return [...byName.values()].map((played) => ({
    name: played[0].friend.trim(),
    ...tally(played),
    earlyWins: played.filter((match) => match.by && match.result === 'human').length,
    earlyLosses: played.filter((match) => match.by && match.result === 'bot').length,
  }))
}
