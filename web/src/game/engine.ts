export const RANKS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] as const
export type Rank = (typeof RANKS)[number]
/** The four calibrated tiers, weakest first (plan 2.3). */
export type LadderTier = 'beginner' | 'casual' | 'skilled' | 'expert'
/** Every rival: the ladder, plus Echo, who adapts to the player and so has no fixed strength (plan 6.5). */
export type Difficulty = LadderTier | 'adaptive'
export type RoundWinner = 'human' | 'bot' | 'tie'
export type MatchWinner = 'human' | 'bot' | 'draw'
export type MatchPhase = 'awaiting_bid' | 'complete'

/** The full game, and the two quick games (plan 6.7). The rules engine itself takes any deck of 2-13 cards, as Python does. */
export const DECK_SIZES = [13, 9, 7] as const
export type DeckSize = (typeof DECK_SIZES)[number]
export const FULL_DECK: DeckSize = 13

export function isDeckSize(value: unknown): value is DeckSize {
  return value === 13 || value === 9 || value === 7
}

/** The cards 1..deckSize, ascending. */
export function deckRanks(deckSize: number = FULL_DECK): Rank[] {
  return RANKS.slice(0, deckSize)
}

/**
 * What happens to a tied prize (plan 6.7). `carry`, the standard rule: it joins the next prize and
 * whoever wins that round takes both. `discard`: nobody scores it. Python's `TIE_RULES` matches.
 */
export const TIE_RULES = ['carry', 'discard'] as const
export type TieRule = (typeof TIE_RULES)[number]
export const STANDARD_TIES: TieRule = 'carry'

export function isTieRule(value: unknown): value is TieRule {
  return value === 'carry' || value === 'discard'
}

/**
 * Whether the prize order is public (plan 6.7). `hidden`, the standard game: each prize is turned
 * over at the start of its round. `open` (open hand): the whole prize deck is dealt face up before
 * round 1, so both players know the order. The rules are the same; open-hand bots read observation
 * v3, which carries the order. Python's `PRIZE_ORDERS` matches.
 */
export const PRIZE_ORDERS = ['hidden', 'open'] as const
export type PrizeOrder = (typeof PRIZE_ORDERS)[number]
export const STANDARD_ORDER: PrizeOrder = 'hidden'

export function isPrizeOrder(value: unknown): value is PrizeOrder {
  return value === 'hidden' || value === 'open'
}

/** Every point in a deal: 91 for 13 cards, 45 for 9, 28 for 7. */
export function totalPoints(deckSize: number = FULL_DECK): number {
  return (deckSize * (deckSize + 1)) / 2
}

export interface RoundResult {
  readonly round: number
  readonly prize: Rank
  readonly potValue: number
  readonly humanBid: Rank
  readonly botBid: Rank
  readonly winner: RoundWinner
  readonly awarded: number
  readonly carriedAfter: number
  readonly humanScore: number
  readonly botScore: number
}

export interface MatchState {
  readonly seed: number
  /** Cards per hand and in the prize deck: 13, or fewer in a quick game. */
  readonly deckSize: number
  /** What a tie does to the prize (plan 6.7). States built before it lack the field and play `carry`. */
  readonly tieRule: TieRule
  /** Whether the prize order is face up (plan 6.7). States built before it lack the field and are `hidden`. */
  readonly prizeOrder: PrizeOrder
  readonly round: number
  readonly remainingHumanBids: readonly Rank[]
  readonly remainingBotBids: readonly Rank[]
  /**
   * The prizes are drawn round by round (plan P7.7): nobody knows the next one until both bids of a
   * round are open, and `applyBidPair` must be told it. `seed` then only names the deal. Absent when
   * the seed decides the whole order, as in every match against a bot.
   */
  readonly drawn?: true
  /** The face-down prizes in the order they will be revealed (public only when `prizeOrder` is `open`). In a `drawn` match, ascending: the order isn't known. */
  readonly remainingPrizes: readonly Rank[]
  readonly revealedPrizes: readonly Rank[]
  readonly currentPrize: Rank | null
  readonly carriedPot: number
  readonly humanScore: number
  readonly botScore: number
  readonly history: readonly RoundResult[]
  readonly phase: MatchPhase
  readonly winner: MatchWinner | null
}

export interface PlayerAction {
  readonly rank: Rank
}

function isRank(value: number): value is Rank {
  return Number.isInteger(value) && value >= 1 && value <= 13
}

function mulberry32(seed: number): () => number {
  let value = seed >>> 0
  return () => {
    value += 0x6d2b79f5
    let next = value
    next = Math.imul(next ^ (next >>> 15), next | 1)
    next ^= next + Math.imul(next ^ (next >>> 7), next | 61)
    return ((next ^ (next >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffledPrizes(seed: number, deckSize: number = FULL_DECK): Rank[] {
  const random = mulberry32(seed)
  const prizes = deckRanks(deckSize)
  for (let index = prizes.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1))
    ;[prizes[index], prizes[swapIndex]] = [prizes[swapIndex], prizes[index]]
  }
  return prizes
}

export function startMatch(seed: number, deckSize: number = FULL_DECK, tieRule: TieRule = STANDARD_TIES, prizeOrder: PrizeOrder = STANDARD_ORDER): MatchState {
  if (!Number.isFinite(seed)) throw new Error('Match seed must be a finite number.')
  if (!Number.isInteger(deckSize) || deckSize < 2 || deckSize > RANKS.length) throw new Error('A deck holds 2 to 13 cards.')
  if (!isTieRule(tieRule)) throw new Error('Unknown tie rule.')
  if (!isPrizeOrder(prizeOrder)) throw new Error('Unknown prize order.')
  const normalizedSeed = Math.trunc(seed) >>> 0
  const prizes = shuffledPrizes(normalizedSeed, deckSize)
  return {
    seed: normalizedSeed,
    deckSize,
    tieRule,
    prizeOrder,
    round: 1,
    remainingHumanBids: deckRanks(deckSize),
    remainingBotBids: deckRanks(deckSize),
    remainingPrizes: prizes.slice(1),
    revealedPrizes: [prizes[0]],
    currentPrize: prizes[0],
    carriedPot: 0,
    humanScore: 0,
    botScore: 0,
    history: [],
    phase: 'awaiting_bid',
    winner: null,
  }
}

/**
 * A hidden-order match whose prizes are drawn as it goes (plan P7.7), starting from its first prize.
 * The rules are the same; only where the next prize comes from differs. `seed` just names the deal.
 */
export function startDrawnMatch(seed: number, firstPrize: Rank, deckSize: number = FULL_DECK, tieRule: TieRule = STANDARD_TIES): MatchState {
  return {
    ...startMatch(seed, deckSize, tieRule, 'hidden'),
    drawn: true,
    remainingPrizes: removeRank(deckRanks(deckSize), firstPrize, 'Prize'),
    revealedPrizes: [firstPrize],
    currentPrize: firstPrize,
  }
}

function removeRank(cards: readonly Rank[], rank: Rank, what: 'Bid' | 'Prize' = 'Bid'): Rank[] {
  const index = cards.indexOf(rank)
  if (index === -1) throw new Error(`${what} ${rank} is not available.`)
  return [...cards.slice(0, index), ...cards.slice(index + 1)]
}

/** Plays a round. A `drawn` match must be told the `nextPrize`, except in its last round; any other match takes it from its own order. */
export function applyBidPair(state: MatchState, humanBid: number, botBid: number, nextPrize?: Rank): MatchState {
  if (state.phase !== 'awaiting_bid' || state.currentPrize === null) {
    throw new Error('This match is already complete.')
  }
  if (!isRank(humanBid) || !isRank(botBid)) throw new Error('Bids must be ranks from 1 to 13.')

  const nextHumanBids = removeRank(state.remainingHumanBids, humanBid)
  const nextBotBids = removeRank(state.remainingBotBids, botBid)
  const potValue = state.carriedPot + state.currentPrize
  const roundWinner: RoundWinner = humanBid === botBid ? 'tie' : humanBid > botBid ? 'human' : 'bot'
  const humanScore = state.humanScore + (roundWinner === 'human' ? potValue : 0)
  const botScore = state.botScore + (roundWinner === 'bot' ? potValue : 0)
  // Under `discard` a tied pot is lost; RoundResult.carriedAfter is then 0 for the tie.
  const carriedAfter = roundWinner === 'tie' && state.tieRule !== 'discard' ? potValue : 0
  const result: RoundResult = {
    round: state.round,
    prize: state.currentPrize,
    potValue,
    humanBid,
    botBid,
    winner: roundWinner,
    awarded: roundWinner === 'tie' ? 0 : potValue,
    carriedAfter,
    humanScore,
    botScore,
  }
  const history = [...state.history, result]
  const isComplete = state.round === state.deckSize

  if (isComplete) {
    const winner: MatchWinner = humanScore === botScore ? 'draw' : humanScore > botScore ? 'human' : 'bot'
    return {
      ...state,
      round: state.deckSize,
      remainingHumanBids: nextHumanBids,
      remainingBotBids: nextBotBids,
      remainingPrizes: [],
      currentPrize: null,
      carriedPot: carriedAfter,
      humanScore,
      botScore,
      history,
      phase: 'complete',
      winner,
    }
  }

  if (state.drawn && nextPrize === undefined) throw new Error('The next prize of this match has to be drawn.')
  const prize = state.drawn && nextPrize !== undefined ? nextPrize : state.remainingPrizes[0]
  return {
    ...state,
    round: state.round + 1,
    remainingHumanBids: nextHumanBids,
    remainingBotBids: nextBotBids,
    remainingPrizes: removeRank(state.remainingPrizes, prize, 'Prize'),
    revealedPrizes: [...state.revealedPrizes, prize],
    currentPrize: prize,
    carriedPot: carriedAfter,
    humanScore,
    botScore,
    history,
  }
}

/** The deal of `match` before its first round. */
export function dealOf(match: MatchState): MatchState {
  return match.drawn
    ? startDrawnMatch(match.seed, match.revealedPrizes[0], match.deckSize, match.tieRule)
    : startMatch(match.seed, match.deckSize, match.tieRule, match.prizeOrder)
}

/** Plays on `state` the round that came next in `match`, a later state of the same deal. */
export function replayRound(state: MatchState, match: MatchState): MatchState {
  const { humanBid, botBid } = match.history[state.history.length]
  return applyBidPair(state, humanBid, botBid, match.revealedPrizes[state.round])
}

export type CardLabelStyle = 'faces' | 'numbers'

/** A card's printed label: A, 2-10, J, Q, K, or its plain point value in the numbers style. */
export function rankLabel(rank: Rank, style: CardLabelStyle = 'faces'): string {
  if (style === 'numbers') return String(rank)
  if (rank === 1) return 'A'
  if (rank === 11) return 'J'
  if (rank === 12) return 'Q'
  if (rank === 13) return 'K'
  return String(rank)
}

export function createSeed(): number {
  const values = new Uint32Array(1)
  globalThis.crypto?.getRandomValues?.(values)
  return values[0] || (Date.now() >>> 0)
}

