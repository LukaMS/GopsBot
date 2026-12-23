/**
 * The coach (plan P8.3): what each card in a hand was worth in a position, and whether a bid can
 * fairly be called an error.
 *
 * Every (my bid, rival bid) pair is worth a chance to win the match, with good play by both sides
 * from the next round on. With few cards left those chances are exact; before that they come from
 * the Expert's network, read from both seats and averaged, which takes out part of its noise.
 *
 * A bid is then judged from what the player could know, in two ways:
 *
 * - `perfect`: against perfect play. A round often has many perfect mixes, and which one a solver
 *   returns is chance, so a bid gets the one that is kindest to it. The network's own error makes
 *   more mixes look perfect or not, so there a rival may also be slightly less than perfect.
 * - `expected`: against what this rival could be expected to bid, judged from the cards it had
 *   played so far and never from the bid it was about to make.
 *
 * `game/review.ts` only calls a bid an error if it falls short in both. The same model of a bidder
 * also watches the player, to tell how well their next card could be guessed from the ones before.
 */
import { bidLoss, SMALLEST_ERROR, type ChancePair } from '../game/bidLoss'
import type { Rank } from '../game/engine'
import { ExactSolver } from './exact'
import { OpponentModel } from './exploit'
import { solveMatrixGame } from './matrixGame'
import type { Mlp } from './mlp'
import { modelPrizeOrder, modelTies, payoffMatrix, searchPayoff, type SearchPosition } from './search'

export type AnalysisSource = 'opening' | 'network' | 'exact'

/** Hands of up to this many cards are solved exactly: about a quarter of a second on a laptop. */
export const EXACT_CARDS = 7
/** With the prize order known there is far less to work out. */
export const EXACT_CARDS_OPEN = 9
/**
 * With this many cards a solution takes a few seconds, so only a bid that the network calls an error is
 * checked that way. The network is wrong about one such call in fifteen here (`coach-v4`).
 */
export const CHECKED_CARDS = 8

/**
 * How far from perfect the kindest rival may be, in win chance. The exact solver needs next to
 * none; for the network it is about the error of its values (`training/reports/coach-v4/`).
 */
const TOLERANCE: Record<AnalysisSource, number> = { exact: 0.005, opening: 0.02, network: 0.02 }

export interface PositionAnalysis {
  /** The own cards, ascending. The arrays below follow this order. */
  readonly cards: readonly Rank[]
  /** The equilibrium mix: how often best play bids each card. */
  readonly best: readonly number[]
  /** Each bid's chance to win (a draw counts half) against the rival's equilibrium mix. */
  readonly bidValues: readonly number[]
  /** The chance to win under best play by both sides. */
  readonly value: number
  readonly source: AnalysisSource
}

export interface BidAnalysis {
  readonly source: AnalysisSource
  /** The card that does best when both measures count. It is the bid itself when nothing was better. */
  readonly better: Rank
  readonly perfect: ChancePair
  readonly expected: ChancePair
  /** The card that does best against what the rival could be expected to bid, whatever perfect play thinks of it. */
  readonly reply: Rank
  readonly replyChance: number
  /** What the rival could be expected to bid: the chance of each of its cards, ascending. */
  readonly rivalCards: readonly Rank[]
  readonly rivalMix: readonly number[]
  /** The card the player could have been expected to bid, judged in the same way. */
  readonly guess: Rank
  /** How sure it is, after this bid, that the player's cards follow the prizes (0 to 1). */
  readonly follows: number
  /** What is known after this round. The next round's analysis starts from it. */
  readonly evidence: Evidence
}

/** What the bids so far say about each kind of bidder (`OpponentModel.evidence`), for both sides. */
export interface Evidence {
  readonly rival: readonly number[]
  readonly player: readonly number[]
}

type Matrix = readonly (readonly number[])[]

const ascending = (cards: readonly Rank[]): Rank[] => [...cards].sort((a, b) => a - b)

/** A win/loss value (+1 / 0 / -1) as a chance to win. */
function asChance(value: number): number {
  return Math.min(1, Math.max(0, (value + 1) / 2))
}

/** Each row of the matrix averaged over a column mix. */
function against(matrix: Matrix, mix: ArrayLike<number>): number[] {
  return matrix.map((row) => row.reduce((sum, entry, j) => sum + entry * mix[j], 0))
}

/** The mean of a game seen from one seat and the same game seen from the other. */
function bothSeats(mine: Matrix, theirs: Matrix): number[][] {
  return mine.map((row, i) => row.map((entry, j) => (entry - theirs[j][i]) / 2))
}

function otherSeat(position: SearchPosition): SearchPosition {
  return { ...position, own: position.rival, rival: position.own, ownScore: position.rivalScore, rivalScore: position.ownScore }
}

/** The last solver used. The rounds of one match share it, so only the first one takes time. */
let solver: { readonly key: string; readonly exact: ExactSolver } | null = null

function exactSolver(model: Mlp, position: SearchPosition, limit?: number): ExactSolver {
  const ties = modelTies(model)
  const order = modelPrizeOrder(model) === 'open' ? position.order ?? [] : null
  const key = `${ties}:${order ? order.join() : 'hidden'}`
  if (solver?.key !== key) {
    // A later round of the same open-order match knows the end of the same order.
    const known = order && solver?.key.startsWith(`${ties}:`) && solver.key.endsWith(`,${order.join()}`)
    if (!known) solver = { key, exact: new ExactSolver(ties, order, limit) }
  }
  return solver!.exact
}

/**
 * The win/loss value of every pair of bids: rows are the own cards ascending, columns the rival's.
 * `exactCards` moves the hand size from which it is exact, to measure one source against the other.
 */
export function coachPayoff(model: Mlp, position: SearchPosition, exactCards?: number): { readonly matrix: number[][]; readonly source: AnalysisSource } {
  const reward = model.header.search?.reward
  if (reward !== 'win_loss' && reward !== 'mixed') throw new Error('The coach needs a search model that values wins and losses.')
  const limit = exactCards ?? (modelPrizeOrder(model) === 'open' ? EXACT_CARDS_OPEN : EXACT_CARDS)
  if (position.own.length <= limit) {
    // Nine cards are only ever solved to measure the network, on a computer with the memory for it.
    const matrix = exactSolver(model, position, position.own.length > 8 ? 1 << 23 : undefined).payoff(position.own, position.rival, position.unrevealed, position.prize + position.carried, position.ownScore - position.rivalScore)
    return { matrix, source: 'exact' }
  }
  if (position.round === 1) {
    const first = searchPayoff(model, position)
    // Round 1 is the same from both seats.
    if (first.source === 'opening') return { matrix: bothSeats(first.matrix, first.matrix), source: 'opening' }
  }
  return { matrix: bothSeats(payoffMatrix(model, reward, position), payoffMatrix(model, reward, otherSeat(position))), source: 'network' }
}

/** Best play in a position, for the hints. */
export function analyzePosition(model: Mlp, position: SearchPosition): PositionAnalysis {
  const { matrix, source } = coachPayoff(model, position)
  const solution = solveMatrixGame(matrix)
  return {
    cards: ascending(position.own),
    best: Array.from(solution.row, (weight) => Math.max(0, weight)),
    bidValues: against(matrix, solution.column).map(asChance),
    value: asChance(solution.value),
    source,
  }
}

/**
 * What a row is worth against the kindest of the near-perfect rivals: the mixes that hold every row
 * to `limit` or less. That is a linear program, max A_i y with A y <= limit; its dual has one
 * variable, the price of the promise, and a matrix game for every price.
 */
export function kindestValue(matrix: Matrix, row: number, limit: number): number {
  const mine = matrix[row]
  const bound = (logPrice: number) => {
    const price = Math.exp(logPrice)
    return (limit - solveMatrixGame(matrix.map((other) => other.map((entry, j) => entry - price * mine[j]))).value) / price
  }
  // The bound is unimodal in the price: golden-section search.
  const ratio = (Math.sqrt(5) - 1) / 2
  let low = Math.log(1e-3)
  let high = Math.log(1e3)
  let left = high - ratio * (high - low)
  let right = low + ratio * (high - low)
  let atLeft = bound(left)
  let atRight = bound(right)
  for (let step = 0; step < 28; step += 1) {
    if (atLeft < atRight) {
      high = right
      right = left
      atRight = atLeft
      left = high - ratio * (high - low)
      atLeft = bound(left)
    } else {
      low = left
      left = right
      atLeft = atRight
      right = low + ratio * (high - low)
      atRight = bound(right)
    }
  }
  return Math.min(limit, atLeft, atRight)
}

/**
 * Judge a bid that was made. `rivalBid` is only used for what it says about the rounds after this
 * one, and `evidence` is what the rounds before it said (left out in round 1).
 */
export function analyzeBid(model: Mlp, position: SearchPosition, bid: Rank, rivalBid: Rank, evidence?: Evidence): BidAnalysis {
  const analysis = judgeBid(model, position, bid, rivalBid, evidence)
  const check = analysis.source === 'network' && position.own.length === CHECKED_CARDS && bidLoss(analysis) >= SMALLEST_ERROR
  return check ? judgeBid(model, position, bid, rivalBid, evidence, CHECKED_CARDS) : analysis
}

/** One judgement, exact from `exactCards` cards (see `coachPayoff`). */
export function judgeBid(model: Mlp, position: SearchPosition, bid: Rank, rivalBid: Rank, evidence?: Evidence, exactCards?: number): BidAnalysis {
  const cards = ascending(position.own)
  const rivalCards = ascending(position.rival)
  const made = cards.indexOf(bid)
  const answer = rivalCards.indexOf(rivalBid)
  if (made < 0 || answer < 0) throw new Error('The bids are not in the position.')
  const exploit = model.header.search?.exploit
  if (!exploit) throw new Error('The coach needs a model that reads its rival.')
  const { matrix, source } = coachPayoff(model, position, exactCards)
  const solution = solveMatrixGame(matrix)

  const prizeRank = 1 + position.unrevealed.filter((prize) => prize < position.prize).length
  /** What a bidder could be expected to do here from its earlier bids, and what is known once its bid is seen. */
  const read = (hand: readonly Rank[], balanced: ArrayLike<number>, index: number, before?: readonly number[]) => {
    const bidder = new OpponentModel(exploit.hypotheses, exploit.lapse)
    if (before) bidder.restore(before)
    const predictions = bidder.predict(hand, position.prize, position.carried, prizeRank, balanced, position.unrevealed)
    const mix = Array.from(bidder.predictive(predictions))
    bidder.observe(predictions, index)
    const follows = bidder.posterior().reduce((sum, weight, h) => sum + (['value', 'rank'].includes(exploit.hypotheses[h].kind) ? weight : 0), 0)
    return { mix, follows, evidence: bidder.evidence() }
  }
  const rival = read(rivalCards, solution.column, answer, evidence?.rival)
  const player = read(cards, solution.row, made, evidence?.player)

  const sound = against(matrix, solution.column)
  const likely = against(matrix, rival.mix)
  const top = Math.max(...likely)
  const regrets = cards.map((_, index) => Math.max(solution.value - sound[index], top - likely[index]))
  let better = made
  regrets.forEach((regret, index) => { if (regret < regrets[better] - 1e-9) better = index })

  const kindest = (index: number) => asChance(Math.min(solution.value, kindestValue(matrix, index, solution.value + 2 * TOLERANCE[source])))
  const perfect = { better: kindest(better), bid: better === made ? 0 : kindest(made) }
  return {
    source,
    better: cards[better],
    perfect: better === made ? { better: perfect.better, bid: perfect.better } : perfect,
    expected: { better: asChance(likely[better]), bid: asChance(likely[made]) },
    reply: cards[likely.indexOf(top)],
    replyChance: asChance(top),
    rivalCards,
    rivalMix: rival.mix,
    guess: cards[player.mix.indexOf(Math.max(...player.mix))],
    follows: player.follows,
    evidence: { rival: rival.evidence, player: player.evidence },
  }
}
