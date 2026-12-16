/**
 * Depth-1 matrix-game search over a value network: the TS twin of `ValueSearchAgent` in
 * `training/gops_rl/search.py` (plan 2.1), checked against it by `contracts/fixtures/search-parity.json`.
 *
 * GOPS hides nothing, so after a prize is revealed the next position is known for every pair of
 * bids up to the next reveal. The payoff of (my bid, rival bid) is V averaged over the possible
 * next prizes (or the exact result in the last round). Solving that matrix game gives a properly
 * mixed strategy, which is hard to exploit. Round 1 depends only on the prize, so its 13
 * strategies ship precomputed in the model file.
 */
import { isTieRule, STANDARD_TIES, type Rank, type TieRule } from '../game/engine'
import { EndgameSolver, MAX_ENDGAME_CARDS, shapeReward } from './endgame'
import { solveMatrixGame } from './matrixGame'
import type { Mlp, SearchHeader } from './mlp'

const FULL_DECK = 13
/** Matrix games an endgame solver may remember before it starts over: a 5-card endgame adds a few thousand, about 150 bytes each. */
const ENDGAME_MEMO_LIMIT = 50_000

/** A position from the searching player's seat, right after the prize is revealed. */
export interface SearchPosition {
  readonly round: number
  readonly own: readonly Rank[]
  readonly rival: readonly Rank[]
  /** Face-down prizes, not counting the current one. */
  readonly unrevealed: readonly Rank[]
  readonly prize: Rank
  readonly carried: number
  readonly ownScore: number
  readonly rivalScore: number
}

export interface SearchResult {
  /** The own cards, ascending; `strategy[i]` is the probability of bidding `cards[i]`. */
  readonly cards: readonly Rank[]
  readonly strategy: Float64Array
  /** The matrix game's value for the searching player, in the model's reward units. */
  readonly value: number
  /** Row i, column j: own bid `cards[i]` against the rival's j-th lowest card. Null when the opening table or the endgame solver was used. */
  readonly matrix: number[][] | null
  /** Which part of the bot decided: the precomputed openings, the network search, or the exact endgame. */
  readonly source: 'opening' | 'network' | 'endgame'
}

export interface SearchOptions {
  /** Read round 1 from the model's precomputed openings (default true). */
  readonly useOpenings?: boolean
  /** Solve the last rounds exactly when the model's header asks for it (default true). */
  readonly useEndgame?: boolean
}

/** One solver per model and reward settings, kept for the visit so later rounds reuse the solved subtree. */
const endgameSolvers = new WeakMap<Mlp, EndgameSolver>()

function endgameSolverFor(model: Mlp, reward: SearchHeader['reward'], tiebreak: number): EndgameSolver {
  let solver = endgameSolvers.get(model)
  const deckSize = modelDeckSize(model)
  const ties = modelTies(model)
  if (!solver || solver.reward !== reward || solver.tiebreak !== tiebreak || solver.deckSize !== deckSize || solver.ties !== ties) {
    solver = new EndgameSolver(reward, tiebreak, deckSize, ties)
    endgameSolvers.set(model, solver)
  } else if (solver.size > ENDGAME_MEMO_LIMIT) {
    solver.clear()
  }
  return solver
}

/** The deck a search model was trained for: 13, or a quick game's 9 or 7 (plan 6.7). Other models count as 13. */
export function modelDeckSize(model: Mlp): number {
  return model.header.search?.deckSize ?? FULL_DECK
}

/** The tie rule a search model was trained for (plan 6.7): `carry` unless its header says `discard`. */
export function modelTies(model: Mlp): TieRule {
  const ties = model.header.search?.ties ?? STANDARD_TIES
  if (!isTieRule(ties)) throw new Error(`The search model's tie rule ${String(ties)} is not supported.`)
  return ties
}

/** Every point in a deal of `deckSize` cards. */
function maximumScore(deckSize: number): number {
  return (deckSize * (deckSize + 1)) / 2
}

function cardsIn(observation: ArrayLike<number>, start: number, deckSize: number): Rank[] {
  const cards: Rank[] = []
  for (let index = 0; index < FULL_DECK; index += 1) {
    if (observation[start + index] <= 0.5) continue
    if (index >= deckSize) throw new Error(`The observation holds a card above ${deckSize}.`)
    cards.push((index + 1) as Rank)
  }
  return cards
}

/**
 * Read a position back out of a v1 or v2 observation (both start with the same 56 features).
 * The observation doesn't say how long the deal is, so a quick game must pass its `deckSize`.
 */
export function positionFromObservation(observation: ArrayLike<number>, deckSize: number = FULL_DECK): SearchPosition {
  if (observation.length < 56) throw new Error('The observation is too short to search from.')
  const own = cardsIn(observation, 0, deckSize)
  const rival = cardsIn(observation, 13, deckSize)
  const unrevealed = cardsIn(observation, 26, deckSize)
  const prizes = cardsIn(observation, 39, deckSize)
  if (own.length === 0 || own.length !== rival.length || unrevealed.length !== own.length - 1 || prizes.length !== 1) {
    throw new Error('The observation does not describe a valid position.')
  }
  const maximum = maximumScore(deckSize)
  return {
    round: deckSize - own.length + 1,
    own,
    rival,
    unrevealed,
    prize: prizes[0],
    carried: Math.round(observation[52] * maximum),
    ownScore: Math.round(observation[53] * maximum),
    rivalScore: Math.round(observation[54] * maximum),
  }
}

export { shapeReward }

/**
 * Write the observation of a position, from the player to move, into `target` at `offset`.
 * Matches `VectorGOPSEnvironment.observe`, including its float32 rounding of the scalars.
 */
function writeObservation(
  target: Float64Array,
  offset: number,
  size: number,
  deckSize: number,
  own: readonly number[],
  rival: readonly number[],
  unrevealed: readonly number[],
  prize: number,
  carried: number,
  ownScore: number,
  rivalScore: number,
  roundsPlayed: number,
): void {
  const maximum = maximumScore(deckSize)
  target.fill(0, offset, offset + size)
  for (const card of own) target[offset + card - 1] = 1
  for (const card of rival) target[offset + 13 + card - 1] = 1
  for (const card of unrevealed) target[offset + 26 + card - 1] = 1
  target[offset + 39 + prize - 1] = 1
  target[offset + 52] = Math.fround(carried / maximum)
  target[offset + 53] = Math.fround(ownScore / maximum)
  target[offset + 54] = Math.fround(rivalScore / maximum)
  target[offset + 55] = Math.fround(roundsPlayed / Math.max(1, deckSize - 1))
  if (size > 56) {
    // The pot and the face-down prizes: the maximum minus both scores, less any discarded ties (plan 6.7).
    let inPlay = carried + prize
    for (const card of unrevealed) inPlay += card
    target[offset + 56] = Math.fround((ownScore - rivalScore) / maximum)
    target[offset + 57] = Math.fround(inPlay / maximum)
    target[offset + 58] = Math.fround((carried + prize) / inPlay)
    target[offset + 59] = Math.fround(Math.max(0, Math.floor((rivalScore + inPlay - ownScore) / 2) + 1) / maximum)
  }
}

/** The observation the value network would see for `position` (exported for tests). */
export function encodePosition(position: SearchPosition, size: number, deckSize: number = FULL_DECK): Float64Array {
  const observation = new Float64Array(size)
  writeObservation(
    observation, 0, size, deckSize, position.own, position.rival, position.unrevealed, position.prize,
    position.carried, position.ownScore, position.rivalScore, position.round - 1,
  )
  return observation
}

/**
 * The payoff of every (own bid, rival bid) pair: the exact reward in the last round, otherwise
 * V of the child position averaged over the next prize. Rows follow `position.own` ascending,
 * columns `position.rival` ascending. The deal's length is the model's (`modelDeckSize`).
 */
export function payoffMatrix(model: Mlp, reward: SearchHeader['reward'], position: SearchPosition): number[][] {
  const own = [...position.own].sort((a, b) => a - b)
  const rival = [...position.rival].sort((a, b) => a - b)
  const reveals = [...position.unrevealed].sort((a, b) => a - b)
  const cards = own.length
  const pot = position.prize + position.carried
  const deckSize = modelDeckSize(model)
  const tieCarries = modelTies(model) === 'carry'
  if (cards === 1) {
    const outcome = Math.sign(own[0] - rival[0])
    return [[shapeReward(position.ownScore - position.rivalScore + outcome * pot, reward, maximumScore(deckSize))]]
  }

  const size = model.observationSize
  const perPair = reveals.length
  const count = cards * cards * perPair
  const observations = new Float64Array(count * size)
  let offset = 0
  for (let i = 0; i < cards; i += 1) {
    const ownAfter = own.filter((_, index) => index !== i)
    for (let j = 0; j < cards; j += 1) {
      const rivalAfter = rival.filter((_, index) => index !== j)
      const outcome = Math.sign(own[i] - rival[j])
      const ownScore = position.ownScore + (outcome > 0 ? pot : 0)
      const rivalScore = position.rivalScore + (outcome < 0 ? pot : 0)
      const carried = outcome === 0 && tieCarries ? pot : 0
      for (let r = 0; r < perPair; r += 1) {
        const unrevealedAfter = reveals.filter((_, index) => index !== r)
        writeObservation(
          observations, offset, size, deckSize, ownAfter, rivalAfter, unrevealedAfter, reveals[r],
          carried, ownScore, rivalScore, position.round,
        )
        offset += size
      }
    }
  }
  const values = model.values(observations, count)
  const matrix: number[][] = []
  let child = 0
  for (let i = 0; i < cards; i += 1) {
    const row: number[] = []
    for (let j = 0; j < cards; j += 1) {
      let sum = 0
      for (let r = 0; r < perPair; r += 1) sum += values[child++]
      row.push(sum / perPair)
    }
    matrix.push(row)
  }
  return matrix
}

/** A position from a deal of another length can't be searched with this model. */
function checkPosition(deckSize: number, position: SearchPosition): void {
  if (!Number.isInteger(deckSize) || deckSize < 2 || deckSize > FULL_DECK) throw new Error(`The search model's deck of ${deckSize} cards is not supported.`)
  const cards = position.own.length
  const highest = Math.max(position.prize, ...position.own, ...position.rival, ...position.unrevealed)
  if (position.round + cards - 1 !== deckSize || highest > deckSize) throw new Error(`The search model is for ${deckSize} cards.`)
}

/**
 * Solve the position. Round 1 reads the model's precomputed openings, and once each hand holds at
 * most `search.endgame.cards` cards the rest of the game is solved exactly (plan 2.2); `options`
 * can turn either off. Everything else is depth-1 search over the value network.
 */
export function searchStrategy(model: Mlp, position: SearchPosition, options: SearchOptions = {}): SearchResult {
  const { useOpenings = true, useEndgame = true } = options
  const search = model.header.search
  if (!search) throw new Error('This model is not a search model.')
  checkPosition(search.deckSize, position)
  const cards = [...position.own].sort((a, b) => a - b)
  if (useOpenings && position.round === 1) {
    const opening = search.openings[position.prize - 1]
    if (opening?.length === search.deckSize) {
      return {
        cards,
        strategy: Float64Array.from(cards, (card) => opening[card - 1]),
        value: search.openingValues?.[position.prize - 1] ?? Number.NaN,
        matrix: null,
        source: 'opening',
      }
    }
  }
  const endgame = search.endgame
  if (useEndgame && endgame && position.own.length <= Math.min(endgame.cards, MAX_ENDGAME_CARDS)) {
    const solution = endgameSolverFor(model, search.reward, endgame.tiebreak).solve(
      position.own, position.rival, position.unrevealed, position.prize + position.carried, position.ownScore - position.rivalScore,
    )
    return { cards: solution.cards, strategy: solution.strategy, value: solution.value, matrix: null, source: 'endgame' }
  }
  const matrix = payoffMatrix(model, search.reward, position)
  const solution = solveMatrixGame(matrix)
  return { cards, strategy: solution.row, value: solution.value, matrix, source: 'network' }
}

/**
 * The matrix game the search bot plays in `position`: the shipped round-1 matrix, the exact
 * endgame payoffs, or the network search, as `searchStrategy` and the Expert choose them. Rows
 * follow `position.own` ascending and columns `position.rival` ascending. Used by the coach
 * (`analysis.ts`), which needs every bid's value and not only the equilibrium.
 */
export function searchPayoff(model: Mlp, position: SearchPosition): { readonly matrix: number[][]; readonly source: SearchResult['source'] } {
  const search = model.header.search
  if (!search) throw new Error('This model is not a search model.')
  checkPosition(search.deckSize, position)
  if (position.round === 1 && position.own.length === search.deckSize) {
    const opening = search.openingMatrices?.[position.prize - 1]
    if (opening?.length === search.deckSize) return { matrix: opening.map((row) => [...row]), source: 'opening' }
  }
  const endgame = search.endgame
  if (endgame && position.own.length <= Math.min(endgame.cards, MAX_ENDGAME_CARDS)) {
    const matrix = endgameSolverFor(model, search.reward, endgame.tiebreak).payoff(
      position.own, position.rival, position.unrevealed, position.prize + position.carried, position.ownScore - position.rivalScore,
    )
    return { matrix, source: 'endgame' }
  }
  return { matrix: payoffMatrix(model, search.reward, position), source: 'network' }
}

/** Draw a card from a mixed strategy. */
export function sampleStrategy(cards: readonly Rank[], strategy: ArrayLike<number>, random: () => number = Math.random): Rank {
  let total = 0
  for (let i = 0; i < cards.length; i += 1) total += Math.max(0, strategy[i])
  let threshold = random() * total
  for (let i = 0; i < cards.length; i += 1) {
    const weight = Math.max(0, strategy[i])
    if (weight > 0 && threshold < weight) return cards[i]
    threshold -= weight
  }
  // Rounding left a sliver past the last card: take the likeliest one.
  let best = 0
  for (let i = 1; i < cards.length; i += 1) if (strategy[i] > strategy[best]) best = i
  return cards[best]
}

/** The search bot's bid for an observation. `legalRanks` must be the bot's hand. */
export function chooseSearchBid(model: Mlp, observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number = Math.random): Rank {
  const position = positionFromObservation(observation)
  const legal = new Set(legalRanks)
  if (legal.size !== position.own.length || position.own.some((card) => !legal.has(card))) {
    throw new Error('The legal bids do not match the bot hand in the observation.')
  }
  const { cards, strategy } = searchStrategy(model, position)
  return sampleStrategy(cards, strategy, random)
}
