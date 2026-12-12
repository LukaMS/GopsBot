import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import mlpFixture from '../../../contracts/fixtures/mlp-parity.json'
import fixture from '../../../contracts/fixtures/search-parity.json'
import type { Rank } from '../game/engine'
import { gameValue, regretMatching, solveMatrixGame } from '../bot/matrixGame'
import { parseMlp } from '../bot/mlp'
import {
  chooseSearchBid,
  encodePosition,
  positionFromObservation,
  sampleStrategy,
  searchStrategy,
  shapeReward,
} from '../bot/search'

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

const modelBytes = readFileSync(resolve(__dirname, '../../..', fixture.model))
const model = parseMlp(toArrayBuffer(modelBytes))

/** A seeded uniform generator (mulberry32) so random matrices are the same every run. */
function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randomMatrix(random: () => number, rows: number, columns: number): number[][] {
  return Array.from({ length: rows }, () => Array.from({ length: columns }, () => 2 * random() - 1))
}

/** How far each side could gain by deviating: 0 for an exact equilibrium. */
function equilibriumGap(matrix: number[][], row: ArrayLike<number>, column: ArrayLike<number>): number {
  const rowBest = Math.max(...matrix.map((entries) => entries.reduce((sum, entry, j) => sum + entry * column[j], 0)))
  const columnBest = Math.min(...matrix[0].map((_, j) => matrix.reduce((sum, entries, i) => sum + row[i] * entries[j], 0)))
  return rowBest - columnBest
}

describe('matrix games', () => {
  it('solves random games exactly, with value bounds that certify the equilibrium', () => {
    const random = seeded(7)
    for (let trial = 0; trial < 200; trial += 1) {
      const size = 1 + Math.floor(random() * 13)
      const matrix = randomMatrix(random, size, size)
      const { value, row, column } = solveMatrixGame(matrix)
      expect(equilibriumGap(matrix, row, column)).toBeLessThan(1e-9)
      expect(Math.abs(gameValue(matrix, row, column) - value)).toBeLessThan(1e-9)
      expect(row.reduce((sum, entry) => sum + entry, 0)).toBeCloseTo(1, 12)
    }
  })

  it('returns a pure saddle point directly, taking the first index on ties', () => {
    expect(solveMatrixGame([[1, 1], [1, 1]])).toMatchObject({ value: 1, row: Float64Array.from([1, 0]), column: Float64Array.from([1, 0]) })
    const solved = solveMatrixGame([[3, 1], [4, 2]])
    expect(solved.value).toBe(2)
    expect([...solved.row]).toEqual([0, 1])
    expect([...solved.column]).toEqual([0, 1])
  })

  it('solves exactly when two rows are equal (a 13-card endgame game that once broke the simplex)', () => {
    const matrix = [
      [1.0000627736192953, -1.000175434511499, -1.0001672138237432, -1.0000374811692223],
      [1.0000617131739082, -1.000098903448362, -1.000175434511499, -1.0000515517016757],
      [0.33337687991191167, 1.000045064691406, 1.0000585368051838, -1.0000891410939534],
      [0.33337687991191167, 1.000045064691406, 1.0000585368051838, -1.0000891410939534],
    ]
    const { row, column } = solveMatrixGame(matrix)
    // Regret matching would leave a gap around 1e-5; the simplex result is exact.
    expect(equilibriumGap(matrix, row, column)).toBeLessThan(1e-12)
  })

  it('solves matching pennies', () => {
    const { value, row, column } = solveMatrixGame([[1, -1], [-1, 1]])
    expect(value).toBeCloseTo(0, 12)
    expect([...row].map((p) => p.toFixed(6))).toEqual(['0.500000', '0.500000'])
    expect([...column].map((p) => p.toFixed(6))).toEqual(['0.500000', '0.500000'])
  })

  it('falls back to regret matching, which gets close to the equilibrium', () => {
    const random = seeded(11)
    for (let trial = 0; trial < 5; trial += 1) {
      const matrix = randomMatrix(random, 13, 13)
      const { value, row, column } = regretMatching(matrix)
      expect(equilibriumGap(matrix, row, column)).toBeLessThan(5e-3)
      expect(Math.abs(value - solveMatrixGame(matrix).value)).toBeLessThan(5e-3)
    }
  })

  it('rejects malformed payoffs', () => {
    expect(() => solveMatrixGame([])).toThrow(/non-empty/)
    expect(() => solveMatrixGame([[1, 2], [3]])).toThrow(/rectangular/)
    expect(() => solveMatrixGame([[Number.NaN]])).toThrow(/finite/)
  })
})

describe('batched value pass', () => {
  for (const sample of mlpFixture.cases) {
    it(`matches the single forward pass on ${sample.name}`, () => {
      const net = parseMlp(toArrayBuffer(Uint8Array.from(atob(sample.file), (char) => char.charCodeAt(0))))
      // Odd and even row counts exercise the paired rows and the leftover row.
      for (const count of [1, 5, 6]) {
        const inputs = sample.inputs.slice(0, count)
        const values = net.values(Float64Array.from(inputs.flat()), count)
        inputs.forEach((input, row) => expect(Math.abs(values[row] - net.forward(input).value)).toBeLessThan(1e-5))
      }
    })
  }
})

describe('depth-1 search matches the Python search', () => {
  it('reads the release value network named by the fixture', () => {
    expect(createHash('sha256').update(modelBytes).digest('hex')).toBe(fixture.sha256)
    expect(model.header.search?.reward).toBe(fixture.reward)
    expect(model.header.search?.openings).toHaveLength(13)
    expect(model.observationSize).toBe(60)
  })

  it('decodes each observation and re-encodes it exactly', () => {
    for (const sample of fixture.cases) {
      const position = positionFromObservation(sample.observation)
      expect(position).toEqual({
        round: sample.round,
        own: sample.own,
        rival: sample.rival,
        unrevealed: sample.unrevealed,
        prize: sample.prize,
        carried: sample.carried,
        ownScore: sample.ownScore,
        rivalScore: sample.rivalScore,
      })
      expect([...encodePosition(position, 60)]).toEqual(sample.observation)
    }
  })

  it(`agrees on all ${fixture.cases.length} positions: matrices to ${fixture.matrixTolerance}, strategies to ${fixture.strategyTolerance}`, () => {
    let worstStrategy = 0
    let worstMatrix = 0
    for (const sample of fixture.cases) {
      const result = searchStrategy(model, positionFromObservation(sample.observation), { useOpenings: false, useEndgame: false })
      expect(result.cards).toEqual(sample.cards)
      result.matrix!.forEach((row, i) =>
        row.forEach((entry, j) => (worstMatrix = Math.max(worstMatrix, Math.abs(entry - sample.matrix[i][j])))),
      )
      result.cards.forEach((card, i) => (worstStrategy = Math.max(worstStrategy, Math.abs(result.strategy[i] - sample.strategy[card - 1]))))
      expect(Math.abs(result.value - sample.value)).toBeLessThan(fixture.matrixTolerance)
    }
    expect(worstMatrix).toBeLessThan(fixture.matrixTolerance)
    expect(worstStrategy).toBeLessThan(fixture.strategyTolerance)
  }, 60000)

  it('ships the same round-1 strategies it would compute', () => {
    for (const sample of fixture.cases.filter((entry) => entry.round === 1)) {
      const position = positionFromObservation(sample.observation)
      const shipped = searchStrategy(model, position)
      expect(shipped.matrix).toBeNull()
      shipped.cards.forEach((card, i) => expect(Math.abs(shipped.strategy[i] - sample.strategy[card - 1])).toBeLessThan(1e-9))
    }
  })
})

describe('search bids', () => {
  it('samples cards in proportion to the strategy', () => {
    const cards = [2, 5, 9] as Rank[]
    const random = seeded(3)
    const counts = new Map<Rank, number>()
    for (let draw = 0; draw < 20000; draw += 1) {
      const card = sampleStrategy(cards, [0.2, 0, 0.8], random)
      counts.set(card, (counts.get(card) ?? 0) + 1)
    }
    expect(counts.get(5)).toBeUndefined()
    expect((counts.get(2) ?? 0) / 20000).toBeCloseTo(0.2, 1)
    expect(sampleStrategy(cards, [0, 1, 0], () => 0.999999)).toBe(5)
  })

  it('bids a card from its hand, and refuses legal bids that are not the hand', () => {
    const sample = fixture.cases.find((entry) => entry.round === 12)!
    const bid = chooseSearchBid(model, sample.observation, sample.own as Rank[])
    expect(sample.own).toContain(bid)
    expect(() => chooseSearchBid(model, sample.observation, [1, 2] as Rank[])).toThrow(/do not match/)
  })

  it('scores the last round with the reward the values use', () => {
    expect(shapeReward(5, 'win_loss')).toBe(1)
    expect(shapeReward(0, 'win_loss')).toBe(0)
    expect(shapeReward(-91, 'margin')).toBe(-1)
    expect(shapeReward(-9.1, 'mixed')).toBeCloseTo(-1.01, 12)
  })
})
