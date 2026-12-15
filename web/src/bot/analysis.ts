/**
 * The coach (plan 6.1): what the Expert's search thinks of every bid in a position.
 *
 * The search bot's matrix game gives the value of each (my bid, rival bid) pair. Against a rival
 * who plays the equilibrium mix, each of my bids is worth its row of the matrix averaged over that
 * mix. The equilibrium's own bids all reach the game's value, and every other bid falls short; the
 * shortfall is what the bid gave away against best play. Values are expected match scores (a win
 * is 1, a draw 1/2), so a shortfall of 0.05 is about 5 points of win chance.
 */
import type { Rank } from '../game/engine'
import { solveMatrixGame } from './matrixGame'
import type { Mlp } from './mlp'
import { searchPayoff, type SearchPosition, type SearchResult } from './search'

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
}

/** Win/loss values (+1 / 0 / -1, plus at most 0.002 of endgame tie-break) as an expected match score. */
function asScore(value: number): number {
  return Math.min(1, Math.max(0, (value + 1) / 2))
}

export function analyzePosition(model: Mlp, position: SearchPosition): PositionAnalysis {
  const reward = model.header.search?.reward
  if (reward !== 'win_loss' && reward !== 'mixed') throw new Error('The coach needs a search model that values wins and losses.')
  const cards = [...position.own].sort((a, b) => a - b)
  const { matrix, source } = searchPayoff(model, position)
  const solution = solveMatrixGame(matrix)
  const bidValues = matrix.map((row) => asScore(row.reduce((sum, entry, j) => sum + entry * solution.column[j], 0)))
  return {
    cards,
    best: Array.from(solution.row, (weight) => Math.max(0, weight)),
    bidValues,
    value: asScore(solution.value),
    source,
  }
}
