import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import fixture from '../../../contracts/fixtures/endgame-parity.json'
import searchFixture from '../../../contracts/fixtures/search-parity.json'
import type { Rank } from '../game/engine'
import { EndgameSolver, MAX_ENDGAME_CARDS } from '../bot/endgame'
import { gameValue } from '../bot/matrixGame'
import { parseMlp } from '../bot/mlp'
import { positionFromObservation, searchStrategy, type SearchPosition } from '../bot/search'

type Reward = 'win_loss' | 'margin' | 'mixed'

const bytes = readFileSync(resolve(__dirname, '../../..', searchFixture.model))
const model = parseMlp(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)

describe('exact endgame solver matches the Python solver', () => {
  it(`agrees on all ${fixture.cases.length} positions: values to ${fixture.valueTolerance}, strategies to ${fixture.strategyTolerance}`, () => {
    const solvers = new Map<string, EndgameSolver>()
    let worstValue = 0
    let worstStrategy = 0
    for (const sample of fixture.cases) {
      const id = `${sample.reward}/${sample.tiebreak}`
      if (!solvers.has(id)) solvers.set(id, new EndgameSolver(sample.reward as Reward, sample.tiebreak))
      const solution = solvers.get(id)!.solve(sample.own, sample.rival, sample.unrevealed, sample.pot, sample.margin)
      expect(solution.cards).toEqual(sample.cards)
      worstValue = Math.max(worstValue, Math.abs(solution.value - sample.value))
      solution.strategy.forEach((probability, i) => (worstStrategy = Math.max(worstStrategy, Math.abs(probability - sample.strategy[i]))))
    }
    expect(worstValue).toBeLessThan(fixture.valueTolerance)
    expect(worstStrategy).toBeLessThan(fixture.strategyTolerance)
  }, 60000)

  it('covers every reward path, decided games, mixed strategies and the largest hands', () => {
    const configs = new Set(fixture.cases.map((sample) => `${sample.reward}/${sample.tiebreak}`))
    expect(configs).toEqual(new Set(['win_loss/0.001', 'win_loss/0', 'margin/0', 'mixed/0.001']))
    expect(fixture.cases.some((sample) => sample.decided)).toBe(true)
    expect(fixture.cases.some((sample) => !sample.decided)).toBe(true)
    expect(fixture.cases.filter((sample) => sample.strategy.filter((p) => p > 1e-6).length > 1).length).toBeGreaterThan(10)
    expect(Math.max(...fixture.cases.map((sample) => sample.own.length))).toBe(MAX_ENDGAME_CARDS)
  })
})

describe('endgame solver', () => {
  it('scores the last round exactly', () => {
    const solver = new EndgameSolver('win_loss')
    expect(solver.solve([7], [9], [], 5, 3)).toMatchObject({ cards: [7], value: -1 })
    expect(solver.solve([7], [7], [], 5, 0).value).toBe(0)
  })

  it('keeps winning prizes after the match is decided, thanks to the tie-break', () => {
    // 40 points ahead with 15 left: every line wins, so without a tie-break the solver dumps its lowest card.
    const plain = new EndgameSolver('win_loss').solve([2, 9, 13], [3, 8, 12], [1, 4], 10, 40)
    expect(plain.value).toBe(1)
    expect(plain.strategy[0]).toBe(1)
    const tiebreak = new EndgameSolver('win_loss', 1e-3).solve([2, 9, 13], [3, 8, 12], [1, 4], 10, 40)
    expect(tiebreak.strategy[0]).toBe(0)
    expect(tiebreak.value).toBeGreaterThan(1)
    expect(tiebreak.value).toBeLessThan(1.001)
  })

  it('plays an equilibrium: no rival bid does better against it than the value', () => {
    const solver = new EndgameSolver('win_loss', 1e-3)
    const own = [1, 5, 8, 12]
    const rival = [2, 5, 9, 11]
    const solution = solver.solve(own, rival, [3, 6, 13], 10, -4)
    // Against each pure rival bid, the expected payoff of the solver's mix is at least its value.
    for (let j = 0; j < rival.length; j += 1) {
      const row = own.map((bid) => {
        const ownLeft = own.filter((card) => card !== bid)
        const rivalLeft = rival.filter((_, index) => index !== j)
        const outcome = Math.sign(bid - rival[j])
        const margin = -4 + outcome * 10
        // The value of each child is the average over the next reveal of the solved 3-card game.
        let total = 0
        for (const prize of [3, 6, 13]) {
          total += solver.solve(ownLeft, rivalLeft, [3, 6, 13].filter((card) => card !== prize), prize + (outcome === 0 ? 10 : 0), margin).value
        }
        return [total / 3]
      })
      expect(gameValue(row, solution.strategy, [1])).toBeGreaterThanOrEqual(solution.value - 1e-9)
    }
  })

  it('rejects positions it cannot solve', () => {
    const solver = new EndgameSolver('win_loss')
    expect(() => solver.solve([1, 2, 3, 4, 5, 6, 7], [1, 2, 3, 4, 5, 6, 7], [8, 9, 10, 11, 12, 13], 1, 0)).toThrow(/at most 6/)
    expect(() => solver.solve([1, 2], [3], [], 4, 0)).toThrow(/same/)
    expect(() => solver.solve([1, 2], [3, 4], [5, 6], 7, 0)).toThrow(/one face-down prize fewer/)
    expect(() => solver.solve([1, 1], [3, 4], [5], 7, 0)).toThrow(/distinct/)
    expect(() => solver.solve([1, 2], [3, 4], [5], 7, 92)).toThrow(/margin/)
    expect(() => new EndgameSolver('win_loss', 1)).toThrow(/tie-break/)
  })

  it('remembers solved positions, so later rounds of the same game are lookups', () => {
    const solver = new EndgameSolver('win_loss', 1e-3)
    solver.solve([1, 5, 8, 12, 13], [2, 5, 9, 11, 13], [3, 4, 6, 10], 7, 2)
    const solved = solver.size
    expect(solved).toBeGreaterThan(100)
    // Both bid 13 (the 7 carries) and prize 10 comes up: that position was solved as part of the tree.
    solver.solve([1, 5, 8, 12], [2, 5, 9, 11], [3, 4, 6], 17, 2)
    expect(solver.size).toBe(solved)
    solver.clear()
    expect(solver.size).toBe(0)
  })
})

describe('the search bot plays the exact endgame', () => {
  it('ships an endgame header on the release search model', () => {
    expect(model.header.search?.endgame).toEqual({ cards: 5, tiebreak: 0.001 })
  })

  it('solves the last five rounds exactly and searches the network before that', () => {
    const solver = new EndgameSolver('win_loss', 1e-3)
    const late = searchFixture.cases.filter((sample) => sample.round >= 9)
    expect(late.length).toBeGreaterThan(10)
    for (const sample of searchFixture.cases.filter((entry) => entry.round >= 2)) {
      const position = positionFromObservation(sample.observation)
      const result = searchStrategy(model, position)
      if (position.own.length > 5) {
        expect(result.source).toBe('network')
        continue
      }
      expect(result.source).toBe('endgame')
      expect(result.matrix).toBeNull()
      const exact = solver.solve(position.own, position.rival, position.unrevealed, position.prize + position.carried, position.ownScore - position.rivalScore)
      expect([...result.strategy]).toEqual([...exact.strategy])
      expect(result.value).toBe(exact.value)
    }
    const opening = searchFixture.cases.find((entry) => entry.round === 1)!
    expect(searchStrategy(model, positionFromObservation(opening.observation)).source).toBe('opening')
  }, 60000) // a few seconds alone; slower when the suite runs in parallel

  it('can be told to use the network in the endgame too', () => {
    const sample = searchFixture.cases.find((entry) => entry.round === 11)!
    const position: SearchPosition = positionFromObservation(sample.observation)
    const result = searchStrategy(model, position, { useEndgame: false })
    expect(result.source).toBe('network')
    expect(result.cards).toEqual(sample.cards as Rank[])
  })
})
