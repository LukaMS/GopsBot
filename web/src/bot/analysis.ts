/**
 * The coach (plans 6.1 and 6.14): what the Expert's search thinks of every bid in a position.
 *
 * The search bot's matrix game gives the value of each (my bid, rival bid) pair. Against a rival
 * who plays the equilibrium mix, each of my bids is worth its row of the matrix averaged over that
 * mix. The equilibrium's own bids all reach the game's value, and every other bid falls short; the
 * shortfall is what the bid gave away against perfect play. Values are expected match scores (a win
 * is 1, a draw 1/2), so a shortfall of 0.05 is about 5 points of win chance.
 *
 * Few rivals play the equilibrium, and against perfect play most of a hand is nearly as good as the
 * best card. So when the mix the rival actually played is known (`replayMixes` in `engines.ts`), each
 * bid is also valued against that mix, on the same matrix. The matrix's values of the next round
 * still assume best play by both sides from there on.
 */
import type { Rank } from '../game/engine'
import { solveMatrixGame } from './matrixGame'
import type { Mlp } from './mlp'
import { searchPayoff, type SearchPosition, type SearchResult } from './search'

/** Every bid against the mix the rival actually played. */
export interface RivalAnalysis {
  /** The rival's cards, ascending. `mix` follows this order. */
  readonly cards: readonly Rank[]
  /** How often the rival bid each of its cards in this position. */
  readonly mix: readonly number[]
  /** Each of my bids' expected match score against that mix, in [0, 1], in the order of my cards. */
  readonly bidValues: readonly number[]
}

export interface PositionAnalysis {
  /** The own cards, ascending. The arrays below follow this order. */
  readonly cards: readonly Rank[]
  /** The equilibrium mix: how often best play bids each card. */
  readonly best: readonly number[]
  /** Each bid's expected match score against the rival's equilibrium mix, in [0, 1]. */
  readonly bidValues: readonly number[]
  /** The position's expected match score under best play by both sides. */
  readonly value: number
  readonly source: SearchResult['source']
  /** Present when the rival's mix was given. */
  readonly rival?: RivalAnalysis
}

/** Win/loss values (+1 / 0 / -1, plus at most 0.002 of endgame tie-break) as an expected match score. */
function asScore(value: number): number {
  return Math.min(1, Math.max(0, (value + 1) / 2))
}

/** Each row of the matrix averaged over a column mix, as an expected match score. */
function against(matrix: readonly (readonly number[])[], mix: ArrayLike<number>): number[] {
  return matrix.map((row) => asScore(row.reduce((sum, entry, j) => sum + entry * mix[j], 0)))
}

/**
 * Analyse a position from the player's seat. `rivalMix` is the chance of each of the rival's cards,
 * ascending, as the rival's engine played the position.
 */
export function analyzePosition(model: Mlp, position: SearchPosition, rivalMix?: ArrayLike<number>): PositionAnalysis {
  const reward = model.header.search?.reward
  if (reward !== 'win_loss' && reward !== 'mixed') throw new Error('The coach needs a search model that values wins and losses.')
  const cards = [...position.own].sort((a, b) => a - b)
  const { matrix, source } = searchPayoff(model, position)
  const solution = solveMatrixGame(matrix)
  let rival: RivalAnalysis | undefined
  if (rivalMix) {
    const mix = Array.from(rivalMix, (weight) => Math.max(0, weight))
    const total = mix.reduce((sum, weight) => sum + weight, 0)
    if (mix.length !== position.rival.length || !(Math.abs(total - 1) < 1e-3)) throw new Error('The rival\'s mix does not fit the position.')
    const shares = mix.map((weight) => weight / total)
    rival = { cards: [...position.rival].sort((a, b) => a - b), mix: shares, bidValues: against(matrix, shares) }
  }
  return {
    cards,
    best: Array.from(solution.row, (weight) => Math.max(0, weight)),
    bidValues: against(matrix, solution.column),
    value: asScore(solution.value),
    source,
    ...(rival ? { rival } : {}),
  }
}
