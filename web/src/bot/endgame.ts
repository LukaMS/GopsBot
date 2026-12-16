/**
 * Exact endgame solver (plan 2.2): the TS twin of `ExactSolver` in `training/gops_rl/solver.py`,
 * checked against it by `contracts/fixtures/endgame-parity.json`.
 *
 * GOPS hides nothing, so once each hand is down to a few cards the rest of the game is small
 * enough to solve by backward induction: after each reveal the two bids form a matrix game whose
 * entries are the values of the next positions. The search bot plays this equilibrium in the last
 * rounds instead of trusting its value network, so it never misplays the end.
 *
 * The recursion, relabelling, memo keys and summation order follow the Python solver exactly, so
 * both pick the same equilibrium even when a matrix game has several.
 */
import { isTieRule, STANDARD_TIES, type Rank, type TieRule } from '../game/engine'
import { solveMatrixGame } from './matrixGame'
import type { SearchHeader } from './mlp'

const DECK_SIZE = 13
const FULL_MAXIMUM_SCORE = 91
const MIXED_MARGIN_WEIGHT = 0.1
/** Hands of up to this many cards keep every memo key below 2^53 (see `key`). */
export const MAX_ENDGAME_CARDS = 6

type Reward = SearchHeader['reward']

/** The final reward for a score margin, like `vector_env.shape_reward`; `maximumScore` is the deal's total (91 for 13 cards). */
export function shapeReward(margin: number, reward: Reward, maximumScore: number = FULL_MAXIMUM_SCORE): number {
  const normalized = margin / maximumScore
  if (reward === 'margin') return normalized
  const outcome = Math.sign(margin)
  return reward === 'win_loss' ? outcome : outcome + MIXED_MARGIN_WEIGHT * normalized
}

export interface EndgameSolution {
  /** The own cards, ascending; `strategy[i]` is the probability of bidding `cards[i]`. */
  readonly cards: readonly Rank[]
  readonly strategy: Float64Array
  /** The equilibrium value in the solver's units: the model's reward plus the tie-break. */
  readonly value: number
}

const CARDS: readonly (readonly number[])[] = Array.from({ length: 1 << DECK_SIZE }, (_, mask) => {
  const cards: number[] = []
  for (let index = 0; index < DECK_SIZE; index += 1) if (mask & (1 << index)) cards.push(index + 1)
  return cards
})
const SUMS = CARDS.map((cards) => cards.reduce((sum, card) => sum + card, 0))

function maskOf(cards: readonly number[]): number {
  let mask = 0
  for (const card of cards) {
    if (!Number.isInteger(card) || card < 1 || card > DECK_SIZE) throw new Error(`Invalid card ${card}.`)
    mask |= 1 << (card - 1)
  }
  return mask
}

function without(mask: number, card: number): number {
  return mask & ~(1 << (card - 1))
}

function popcount(mask: number): number {
  return CARDS[mask].length
}

/**
 * Relabelled hands fit in 12 bits (at most 12 distinct cards), the prizes in 13, the pot in 7
 * (at most 91) and the margin + 128 in 8: 52 bits, so the key is an exact integer.
 */
function key(own: number, rival: number, prizes: number, pot: number, margin: number): number {
  return (((own * 4096 + rival) * 8192 + prizes) * 128 + pot) * 256 + (margin + 128)
}

export class EndgameSolver {
  readonly reward: Reward
  readonly tiebreak: number
  /** Cards in the whole deal (13, or fewer for a quick game); margins are scaled by its total. */
  readonly deckSize: number
  /** What a tie does (plan 6.7): under `discard` the tied pot is lost instead of carried. */
  readonly ties: TieRule
  private readonly maximumScore: number
  private readonly utilities = new Map<number, number>()
  private readonly values = new Map<number, number>()
  private readonly games = new Map<number, { value: number; strategy: Float64Array }>()
  private readonly relabelled = new Map<number, readonly [number, number]>()

  constructor(reward: Reward, tiebreak = 0, deckSize = DECK_SIZE, ties: TieRule = STANDARD_TIES) {
    if (reward !== 'win_loss' && reward !== 'margin' && reward !== 'mixed') throw new Error(`Unknown reward ${String(reward)}.`)
    if (!(tiebreak >= 0 && tiebreak < 1)) throw new Error('The tie-break must be in [0, 1).')
    this.reward = reward
    this.tiebreak = tiebreak
    if (!Number.isInteger(deckSize) || deckSize < 2 || deckSize > DECK_SIZE) throw new Error('A deck holds 2 to 13 cards.')
    this.deckSize = deckSize
    if (!isTieRule(ties)) throw new Error(`Unknown tie rule ${String(ties)}.`)
    this.ties = ties
    const maximum = (this.maximumScore = (deckSize * (deckSize + 1)) / 2)
    for (let margin = -maximum; margin <= maximum; margin += 1) {
      const base = shapeReward(margin, reward, maximum)
      this.utilities.set(margin, tiebreak ? base + tiebreak * (margin / maximum) : base)
    }
  }

  /** Matrix games solved so far (the memo is kept until `clear`). */
  get size(): number {
    return this.games.size
  }

  clear(): void {
    this.values.clear()
    this.games.clear()
    this.relabelled.clear()
  }

  utility(margin: number): number {
    const value = this.utilities.get(margin)
    if (value === undefined) throw new Error(`Margin ${margin} is out of range.`)
    return value
  }

  /**
   * After a reveal: the equilibrium strategy over `own`'s cards. `unrevealed` are the prizes still
   * face down, `pot` the revealed prize plus any carried pot, `margin` own minus rival score.
   */
  solve(own: readonly number[], rival: readonly number[], unrevealed: readonly number[], pot: number, margin: number): EndgameSolution {
    const ownMask = maskOf(own)
    const rivalMask = maskOf(rival)
    const prizes = maskOf(unrevealed)
    const cards = popcount(ownMask)
    if (cards === 0 || cards !== own.length || cards !== popcount(rivalMask) || rival.length !== cards) {
      throw new Error('Both hands must hold the same, non-zero number of distinct cards.')
    }
    if (cards > MAX_ENDGAME_CARDS) throw new Error(`The endgame solver takes at most ${MAX_ENDGAME_CARDS} cards per hand.`)
    if (popcount(prizes) !== cards - 1 || unrevealed.length !== cards - 1) throw new Error('There must be one face-down prize fewer than cards in hand.')
    if (!Number.isInteger(pot) || pot < 1 || pot > this.maximumScore) throw new Error(`Invalid pot ${pot}.`)
    if (!Number.isInteger(margin) || Math.abs(margin) > this.maximumScore) throw new Error(`Invalid margin ${margin}.`)
    let offset = 0
    if (this.reward === 'margin') {
      offset = this.utility(margin)
      margin = 0
    }
    const [relabelledOwn, relabelledRival] = this.relabel(ownMask, rivalMask)
    const game = this.game(relabelledOwn, relabelledRival, prizes, pot, margin)
    return { cards: CARDS[ownMask] as Rank[], strategy: Float64Array.from(game.strategy), value: game.value + offset }
  }

  /**
   * After a reveal: the exact value of every (own bid, rival bid) pair, rows and columns in
   * ascending card order. This is the matrix game `solve` solves; the Expert (`exploit.ts`) plays
   * other strategies on it. Mirrors `ExactSolver.payoff`.
   */
  payoff(own: readonly number[], rival: readonly number[], unrevealed: readonly number[], pot: number, margin: number): number[][] {
    const ownMask = maskOf(own)
    const rivalMask = maskOf(rival)
    const prizes = maskOf(unrevealed)
    const cards = popcount(ownMask)
    if (cards === 0 || cards !== own.length || cards !== popcount(rivalMask) || rival.length !== cards) {
      throw new Error('Both hands must hold the same, non-zero number of distinct cards.')
    }
    if (cards > MAX_ENDGAME_CARDS) throw new Error(`The endgame solver takes at most ${MAX_ENDGAME_CARDS} cards per hand.`)
    if (popcount(prizes) !== cards - 1 || unrevealed.length !== cards - 1) throw new Error('There must be one face-down prize fewer than cards in hand.')
    let offset = 0
    if (this.reward === 'margin') {
      offset = this.utility(margin)
      margin = 0
    }
    // Relabelling keeps the order of the cards, so rows and columns still ascend.
    const [relabelledOwn, relabelledRival] = this.relabel(ownMask, rivalMask)
    return this.payoffOf(relabelledOwn, relabelledRival, prizes, pot, margin).map((row) => row.map((value) => value + offset))
  }

  /** Equilibrium value for `own` before the next prize (drawn from `prizes`) is revealed. */
  private value(own: number, rival: number, prizes: number, carried: number, margin: number): number {
    if (own === 0) return this.utility(margin)
    let offset = 0
    if (this.reward === 'margin') {
      offset = this.utility(margin)
      margin = 0
    } else if (this.reward === 'win_loss' && !this.tiebreak && Math.abs(margin) > SUMS[prizes] + carried) {
      return this.utility(margin)
    }
    const [relabelledOwn, relabelledRival] = this.relabel(own, rival)
    const id = key(relabelledOwn, relabelledRival, prizes, carried, margin)
    let cached = this.values.get(id)
    if (cached === undefined) {
      const reveals = CARDS[prizes]
      let total = 0
      for (const prize of reveals) total += this.game(relabelledOwn, relabelledRival, without(prizes, prize), carried + prize, margin).value
      cached = total / reveals.length
      this.values.set(id, cached)
    }
    return cached + offset
  }

  private game(own: number, rival: number, prizes: number, pot: number, margin: number): { value: number; strategy: Float64Array } {
    const id = key(own, rival, prizes, pot, margin)
    let cached = this.games.get(id)
    if (cached === undefined) {
      const solution = solveMatrixGame(this.payoffOf(own, rival, prizes, pot, margin))
      cached = { value: solution.value, strategy: solution.row }
      this.games.set(id, cached)
    }
    return cached
  }

  private payoffOf(own: number, rival: number, prizes: number, pot: number, margin: number): number[][] {
    const ownCards = CARDS[own]
    const rivalCards = CARDS[rival]
    return ownCards.map((bid) => {
      const ownLeft = without(own, bid)
      return rivalCards.map((rivalBid) => {
        const rivalLeft = without(rival, rivalBid)
        if (bid > rivalBid) return this.value(ownLeft, rivalLeft, prizes, 0, margin + pot)
        if (bid < rivalBid) return this.value(ownLeft, rivalLeft, prizes, 0, margin - pot)
        return this.value(ownLeft, rivalLeft, prizes, this.ties === 'carry' ? pot : 0, margin)
      })
    })
  }

  /** `relabel` for `OrderedEndgameSolver`, which shares this memo. */
  relabelHands(own: number, rival: number): readonly [number, number] {
    return this.relabel(own, rival)
  }

  /** Bids only matter through comparisons, so relabel both hands by rank in their union. */
  private relabel(own: number, rival: number): readonly [number, number] {
    const id = own * 8192 + rival
    let cached = this.relabelled.get(id)
    if (cached === undefined) {
      let relabelledOwn = 0
      let relabelledRival = 0
      let rank = 0
      for (let index = 0; index < DECK_SIZE; index += 1) {
        const bit = 1 << index
        if ((own | rival) & bit) {
          if (own & bit) relabelledOwn |= 1 << rank
          if (rival & bit) relabelledRival |= 1 << rank
          rank += 1
        }
      }
      cached = [relabelledOwn, relabelledRival] as const
      this.relabelled.set(id, cached)
    }
    return cached
  }
}

/**
 * The exact endgame when the prize order is known (plan 6.7, open hand): the TS twin of
 * `OrderedSolver` in `training/gops_rl/solver.py`. Same interface as `EndgameSolver`, except that
 * the face-down prizes are given in the order they will be revealed. With no chance move there is
 * no average over reveals, so the tree is much smaller.
 */
export class OrderedEndgameSolver {
  readonly reward: Reward
  readonly tiebreak: number
  readonly deckSize: number
  readonly ties: TieRule
  readonly prizeOrder = 'open'
  private readonly base: EndgameSolver
  private readonly maximumScore: number
  private readonly values = new Map<string, number>()
  private readonly games = new Map<string, { value: number; strategy: Float64Array }>()

  constructor(reward: Reward, tiebreak = 0, deckSize = DECK_SIZE, ties: TieRule = STANDARD_TIES) {
    this.base = new EndgameSolver(reward, tiebreak, deckSize, ties)
    this.reward = reward
    this.tiebreak = tiebreak
    this.deckSize = deckSize
    this.ties = ties
    this.maximumScore = (deckSize * (deckSize + 1)) / 2
  }

  get size(): number {
    return this.games.size
  }

  clear(): void {
    this.values.clear()
    this.games.clear()
    this.base.clear()
  }

  utility(margin: number): number {
    return this.base.utility(margin)
  }

  private check(own: readonly number[], rival: readonly number[], order: readonly number[], pot: number, margin: number): readonly [number, number] {
    const ownMask = maskOf(own)
    const rivalMask = maskOf(rival)
    const cards = popcount(ownMask)
    if (cards === 0 || cards !== own.length || cards !== popcount(rivalMask) || rival.length !== cards) {
      throw new Error('Both hands must hold the same, non-zero number of distinct cards.')
    }
    if (cards > MAX_ENDGAME_CARDS) throw new Error(`The endgame solver takes at most ${MAX_ENDGAME_CARDS} cards per hand.`)
    if (order.length !== cards - 1 || popcount(maskOf(order)) !== cards - 1) throw new Error('There must be one face-down prize fewer than cards in hand.')
    if (!Number.isInteger(pot) || pot < 1 || pot > this.maximumScore) throw new Error(`Invalid pot ${pot}.`)
    if (!Number.isInteger(margin) || Math.abs(margin) > this.maximumScore) throw new Error(`Invalid margin ${margin}.`)
    return [ownMask, rivalMask]
  }

  /** After a reveal: the equilibrium strategy over `own`'s cards; `order` are the face-down prizes, next first. */
  solve(own: readonly number[], rival: readonly number[], order: readonly number[], pot: number, margin: number): EndgameSolution {
    const [ownMask, rivalMask] = this.check(own, rival, order, pot, margin)
    let offset = 0
    if (this.reward === 'margin') {
      offset = this.utility(margin)
      margin = 0
    }
    const [relabelledOwn, relabelledRival] = this.base.relabelHands(ownMask, rivalMask)
    const game = this.game(relabelledOwn, relabelledRival, order, pot, margin)
    return { cards: CARDS[ownMask] as Rank[], strategy: Float64Array.from(game.strategy), value: game.value + offset }
  }

  /** After a reveal: the exact value of every (own bid, rival bid) pair, rows and columns ascending. */
  payoff(own: readonly number[], rival: readonly number[], order: readonly number[], pot: number, margin: number): number[][] {
    const [ownMask, rivalMask] = this.check(own, rival, order, pot, margin)
    let offset = 0
    if (this.reward === 'margin') {
      offset = this.utility(margin)
      margin = 0
    }
    const [relabelledOwn, relabelledRival] = this.base.relabelHands(ownMask, rivalMask)
    return this.payoffOf(relabelledOwn, relabelledRival, order, pot, margin).map((row) => row.map((value) => value + offset))
  }

  /** Equilibrium value for `own` before `order[0]` is revealed. */
  private value(own: number, rival: number, order: readonly number[], carried: number, margin: number): number {
    if (own === 0) return this.utility(margin)
    let offset = 0
    if (this.reward === 'margin') {
      offset = this.utility(margin)
      margin = 0
    } else if (this.reward === 'win_loss' && !this.tiebreak && Math.abs(margin) > order.reduce((sum, prize) => sum + prize, 0) + carried) {
      return this.utility(margin)
    }
    if ((own & (own - 1)) === 0) {
      const pot = carried + order[0]
      return this.utility(own > rival ? margin + pot : own < rival ? margin - pot : margin) + offset
    }
    const [relabelledOwn, relabelledRival] = this.base.relabelHands(own, rival)
    const id = `${relabelledOwn},${relabelledRival},${order.join('.')},${carried},${margin}`
    let cached = this.values.get(id)
    if (cached === undefined) {
      cached = this.game(relabelledOwn, relabelledRival, order.slice(1), carried + order[0], margin).value
      this.values.set(id, cached)
    }
    return cached + offset
  }

  private game(own: number, rival: number, order: readonly number[], pot: number, margin: number): { value: number; strategy: Float64Array } {
    const id = `${own},${rival},${order.join('.')},${pot},${margin}`
    let cached = this.games.get(id)
    if (cached === undefined) {
      const solution = solveMatrixGame(this.payoffOf(own, rival, order, pot, margin))
      cached = { value: solution.value, strategy: solution.row }
      this.games.set(id, cached)
    }
    return cached
  }

  private payoffOf(own: number, rival: number, order: readonly number[], pot: number, margin: number): number[][] {
    return CARDS[own].map((bid) => {
      const ownLeft = without(own, bid)
      return CARDS[rival].map((rivalBid) => {
        const rivalLeft = without(rival, rivalBid)
        if (bid > rivalBid) return this.value(ownLeft, rivalLeft, order, 0, margin + pot)
        if (bid < rivalBid) return this.value(ownLeft, rivalLeft, order, 0, margin - pot)
        return this.value(ownLeft, rivalLeft, order, this.ties === 'carry' ? pot : 0, margin)
      })
    })
  }
}

/** Either endgame solver: `prizes` are the face-down prizes, as a set, or in reveal order for `OrderedEndgameSolver`. */
export type AnyEndgameSolver = EndgameSolver | OrderedEndgameSolver
