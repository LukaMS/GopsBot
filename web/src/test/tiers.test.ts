import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import fixture from '../../../contracts/fixtures/tier-parity.json'
import type { Rank } from '../game/engine'
import { createEngine } from '../bot/engines'
import { ExpertEngine, OpponentModel, restrictedResponse } from '../bot/exploit'
import { parseMlp, type Hypothesis } from '../bot/mlp'
import { positionFromObservation } from '../bot/search'
import { normalCdf, parsePersonaFile, personaDistribution, playDistribution, policyDistribution } from '../bot/tiers'
import type { ModelManifest } from '../bot/types'

const directory = resolve(__dirname, '../../public/models')
const manifest = JSON.parse(readFileSync(resolve(directory, 'manifest.json'), 'utf-8')) as ModelManifest

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

function file(tier: keyof typeof fixture.files): Buffer {
  return readFileSync(resolve(directory, fixture.files[tier].file))
}

const persona = parsePersonaFile(file('beginner').toString('utf-8'))
const casual = parseMlp(toArrayBuffer(file('casual')))
const skilled = parseMlp(toArrayBuffer(file('skilled')))
const expert = parseMlp(toArrayBuffer(file('expert')))

function worst(actual: ArrayLike<number>, expected: readonly number[]): number {
  expect(actual.length).toBe(expected.length)
  let difference = 0
  for (let i = 0; i < expected.length; i += 1) difference = Math.max(difference, Math.abs(actual[i] - expected[i]))
  return difference
}

describe('normalCdf', () => {
  it('matches reference values to about 1e-15', () => {
    const reference: [number, number][] = [
      [0, 0.5],
      [1, 0.8413447460685429],
      [-1, 0.15865525393145707],
      [2.5, 0.9937903346742238],
      [-3.7, 0.00010779973347738824],
      [5, 0.9999997133484281],
      [-8, 6.22096057427178e-16],
    ]
    for (const [x, value] of reference) expect(Math.abs(normalCdf(x) - value)).toBeLessThan(2e-15)
    expect(normalCdf(Infinity)).toBe(1)
    expect(normalCdf(-Infinity)).toBe(0)
  })

  it('is monotone and symmetric across the series/continued-fraction switch', () => {
    let previous = 0
    for (let x = -10; x <= 10; x += 0.01) {
      const value = normalCdf(x)
      expect(value).toBeGreaterThanOrEqual(previous)
      expect(Math.abs(value + normalCdf(-x) - 1)).toBeLessThan(1e-15)
      previous = value
    }
  })
})

describe('shipped tiers', () => {
  it('lists the four engines, and the files match the manifest and the fixture', () => {
    expect(manifest.models.map((entry) => [entry.difficulty, entry.engine])).toEqual([
      ['beginner', 'persona'],
      ['casual', 'policy'],
      ['skilled', 'policy'],
      ['expert', 'exploit'],
    ])
    for (const entry of manifest.models) {
      const bytes = readFileSync(resolve(directory, entry.file))
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      expect(sha256).toBe(entry.sha256)
      expect(sha256).toBe(fixture.files[entry.difficulty].sha256)
      expect(createEngine(toArrayBuffer(bytes)).kind).toBe(entry.engine)
    }
  })

  it(`persona and policy distributions match Python on ${fixture.positions.length} positions`, () => {
    let difference = 0
    for (const position of fixture.positions) {
      const cards = position.cards as Rank[]
      difference = Math.max(difference, worst(personaDistribution(persona, cards, position.prize, position.carried), position.beginner))
      for (const [model, expected] of [[casual, position.casual], [skilled, position.skilled]] as const) {
        const { logits } = model.forward(position.observation)
        difference = Math.max(difference, worst(playDistribution(model.header.play, logits, cards, position.prize, position.carried), expected))
      }
    }
    expect(difference).toBeLessThan(fixture.distributionTolerance)
    expect(fixture.positions.some((position) => position.carried > 0)).toBe(true)
  })

  it('replays every Expert game round by round: budgets and strategies match Python', () => {
    let strategyDifference = 0
    let budgetDifference = 0
    const sources = new Set<string>()
    for (const game of fixture.expert) {
      const engine = new ExpertEngine(expert)
      for (const round of game.rounds) {
        const decision = engine.decide(positionFromObservation(round.observation))
        expect([...decision.cards]).toEqual(round.cards)
        strategyDifference = Math.max(strategyDifference, worst(decision.strategy, round.strategy))
        budgetDifference = Math.max(budgetDifference, Math.abs(decision.budget - round.budget))
        sources.add(decision.source)
      }
    }
    expect(strategyDifference).toBeLessThan(fixture.strategyTolerance)
    expect(budgetDifference).toBeLessThan(fixture.budgetTolerance)
    expect([...sources].sort()).toEqual(['endgame', 'network', 'opening'])
    // The fixture exercises exploitation: some budgets grow well past the starting one.
    expect(Math.max(...fixture.expert.flatMap((game) => game.rounds.map((round) => round.budget)))).toBeGreaterThan(0.5)
  }, 60000) // about 2 s alone, past the default 5 s when the whole suite runs in parallel

  it('every engine plays a legal card for every fixture position', () => {
    for (const entry of manifest.models) {
      const engine = createEngine(toArrayBuffer(readFileSync(resolve(directory, entry.file))))
      for (const position of fixture.positions.slice(0, 12)) {
        const rank = engine.choose(position.observation, position.cards as Rank[], () => 0.5)
        expect(position.cards).toContain(rank)
      }
    }
  })
})

describe('tier building blocks', () => {
  it('the persona mixes a noisy prize match with wasted high cards', () => {
    const cards = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]
    const plain = personaDistribution({ noise: 1, carryWeight: 0.5, waste: 0, wasteCards: 3 }, cards, 4, 2)
    const total = plain.reduce((sum, p) => sum + p, 0)
    expect(total).toBeCloseTo(1, 12)
    expect(plain.indexOf(Math.max(...plain))).toBe(4) // aims at 4 + 0.5 x 2 = 5
    const wasteful = personaDistribution({ noise: 1, carryWeight: 0.5, waste: 0.3, wasteCards: 3 }, cards, 4, 2)
    expect(wasteful[12]).toBeCloseTo(0.1 + 0.7 * plain[12], 12)
    expect(wasteful[9]).toBeCloseTo(0.7 * plain[9], 12)
    expect(() => parsePersonaFile('{"format":"gops-persona","formatVersion":1,"persona":{"noise":0,"carryWeight":0,"waste":0,"wasteCards":1}}')).toThrow(/invalid/)
    // Plan 6.12: an offset shifts the aim, so aiming at 4 + 0.6 is aiming at 4.6 without one.
    const shifted = personaDistribution({ noise: 1, carryWeight: 0.5, waste: 0.3, wasteCards: 3, offset: 0.6 }, cards, 4, 2)
    const moved = personaDistribution({ noise: 1, carryWeight: 0.5, waste: 0.3, wasteCards: 3 }, cards, 4.6, 2)
    shifted.forEach((p, i) => expect(p).toBeCloseTo(moved[i], 12))
    expect(() => parsePersonaFile('{"format":"gops-persona","formatVersion":1,"persona":{"noise":1,"carryWeight":0,"waste":0,"wasteCards":1,"offset":"x"}}')).toThrow(/invalid/)
    expect(() => parsePersonaFile('not json')).toThrow(/not a GOPS model/)
  })

  it('temperature flattens the policy and the persona weight mixes linearly', () => {
    const logits = [3, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    const cards = [1, 2, 3] as Rank[]
    const sharp = policyDistribution(logits, cards, 1)
    const flat = policyDistribution(logits, cards, 2)
    expect(flat[0]).toBeLessThan(sharp[0])
    const p = { noise: 1.5, carryWeight: 0.5, waste: 0.2, wasteCards: 2 }
    const mixed = playDistribution({ temperature: 2, persona: p, personaWeight: 0.25 }, logits, cards, 2, 0)
    const personaPart = personaDistribution(p, cards, 2, 0)
    for (let i = 0; i < 3; i += 1) expect(mixed[i]).toBeCloseTo(0.75 * flat[i] + 0.25 * personaPart[i], 12)
    expect(() => playDistribution({ temperature: 0 }, logits, cards, 2, 0)).toThrow(/positive/)
  })

  it('the restricted response is the equilibrium at p = 0 and the best response at p = 1', () => {
    const pennies = [[1, -1], [-1, 1]]
    const equilibrium = restrictedResponse(pennies, [0.5, 0.5], 0)
    expect(equilibrium[0]).toBeCloseTo(0.5, 12)
    expect(equilibrium[1]).toBeCloseTo(0.5, 12)
    const best = restrictedResponse(pennies, [0.9, 0.1], 1)
    expect(best[0]).toBeCloseTo(1, 12)
    expect(best[1]).toBeCloseTo(0, 12)
    // (1 - p) A + p (A q) 1^T: at p = 0.5 the blend still has the 50/50 equilibrium; by 0.75 the first row dominates.
    expect(restrictedResponse(pennies, [0.9, 0.1], 0.5)[0]).toBeCloseTo(0.5, 12)
    expect(restrictedResponse(pennies, [0.9, 0.1], 0.75)[0]).toBeCloseTo(1, 12)
  })

  it('the opponent model shifts towards a hypothesis that predicts the bids', () => {
    const hypotheses: Hypothesis[] = [
      { kind: 'value', prior: 1, prizeWeight: 1, carryWeight: 0, offset: 0, noise: 0.6 },
      { kind: 'uniform', prior: 1, prizeWeight: 1, carryWeight: 0, offset: 0, noise: 1 },
    ]
    const model = new OpponentModel(hypotheses, 0.02)
    const cards = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]
    for (const prize of [5, 9, 2]) {
      const predictions = model.predict(cards, prize, 0, 1, new Float64Array(13).fill(1 / 13))
      model.observe(predictions, prize - 1)
    }
    expect(model.posterior()[0]).toBeGreaterThan(0.99)
    model.reset()
    expect(model.posterior()[0]).toBeCloseTo(0.5, 12)
  })

  it('the Expert starts over when a position does not continue the last one', () => {
    const game = fixture.expert[0].rounds
    const engine = new ExpertEngine(expert)
    engine.decide(positionFromObservation(game[0].observation))
    // Skipping round 2 restarts from the prior budget instead of reading a bid.
    const skipped = engine.decide(positionFromObservation(game[2].observation))
    expect(skipped.budget).toBe(expert.header.search!.exploit!.safety)
  })
})
