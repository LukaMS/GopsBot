import { EndgameSolver, OrderedEndgameSolver } from '../bot/endgame'
import { ExactSolver, MAX_EXACT_CARDS } from '../bot/exact'
import { applyBidPair, startMatch, type MatchState, type PrizeOrder, type TieRule } from '../game/engine'

/** A position `cards` from the end, after bids drawn from a seed. */
function position(seed: number, cards: number, ties: TieRule, order: PrizeOrder): MatchState {
  let value = seed * 7919 + 1
  const pick = <T>(from: readonly T[]) => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0
    return from[value % from.length]
  }
  let state = startMatch(seed, 13, ties, order)
  while (state.remainingHumanBids.length > cards) state = applyBidPair(state, pick(state.remainingHumanBids), pick(state.remainingBotBids))
  return state
}
const args = (state: MatchState) => [
  [...state.remainingHumanBids], [...state.remainingBotBids], [...state.remainingPrizes], state.currentPrize! + state.carriedPot, state.humanScore - state.botScore,
] as const

function expectSame(a: readonly (readonly number[])[], b: readonly (readonly number[])[]) {
  expect(a).toHaveLength(b.length)
  a.forEach((row, i) => row.forEach((value, j) => expect(value).toBeCloseTo(b[i][j], 9)))
}

describe('the coach\'s exact solver', () => {
  it.each(['carry', 'discard'] as const)('agrees with the bots\' solver when ties %s', (ties) => {
    const exact = new ExactSolver(ties)
    const bots = new EndgameSolver('win_loss', 0, 13, ties)
    for (let seed = 1; seed <= 12; seed += 1) {
      const state = position(seed, 2 + (seed % 4), ties, 'hidden')
      expectSame(exact.payoff(...args(state)), bots.payoff(...args(state)))
    }
  })

  it('agrees with the bots\' solver when the prize order is known', () => {
    for (let seed = 1; seed <= 8; seed += 1) {
      const state = position(seed, 3 + (seed % 4), 'carry', 'open')
      expectSame(new ExactSolver('carry', state.remainingPrizes).payoff(...args(state)), new OrderedEndgameSolver('win_loss', 0, 13, 'carry').payoff(...args(state)))
    }
  })

  it('gives the other seat the opposite of every value', () => {
    const [own, rival, prizes, pot, margin] = args(position(4, 5, 'carry', 'hidden'))
    const solver = new ExactSolver()
    const mine = solver.payoff(own, rival, prizes, pot, margin)
    solver.payoff(rival, own, prizes, pot, -margin).forEach((row, i) => row.forEach((value, j) => expect(value).toBeCloseTo(-mine[j][i], 12)))
  })

  it('refuses what it can\'t solve', () => {
    const cards = Array.from({ length: MAX_EXACT_CARDS + 1 }, (_, index) => index + 1)
    expect(() => new ExactSolver().payoff(cards, cards, cards.slice(1), 1, 0)).toThrow(/exactly/)
    expect(() => new ExactSolver().payoff([1, 2], [3, 4], [], 1, 0)).toThrow(/exactly/)
  })
})
