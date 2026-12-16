import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import fixture from '../../../contracts/fixtures/adaptive-parity.json'
import { FLOOR, HABITS, HabitHypothesis, PlayerProfile } from '../bot/adaptive'
import { AdaptiveEngine, createEngine, engineForModel } from '../bot/engines'
import { ExpertEngine, type BidContext } from '../bot/exploit'
import { parseMlp } from '../bot/mlp'
import { positionFromObservation, type SearchPosition } from '../bot/search'
import { applyBidPair, startMatch, type MatchState, type Rank } from '../game/engine'
import { playerBids, type BidRecord, type PlayerBid } from '../game/habits'

const bytes = readFileSync(resolve(__dirname, '../../public/models/expert-v2.gmlp'))
const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
const expert = parseMlp(buffer)
const exploit = expert.header.search!.exploit!

/** Dumps the lowest card on small pots and spends the highest on big ones (the league's `hoarder`). */
function hoarder(state: MatchState): Rank {
  const hand = [...state.remainingHumanBids].sort((a, b) => a - b)
  return state.currentPrize! + state.carriedPot >= 9 ? hand.at(-1)! : hand[0]
}

function history(style: (state: MatchState) => Rank, seeds: readonly number[]): BidRecord[] {
  return seeds.map((seed) => {
    let state = startMatch(seed)
    while (state.phase !== 'complete') state = applyBidPair(state, style(state), Math.min(...state.remainingBotBids) as Rank)
    return { seed, bids: state.history.map((round) => [round.humanBid, round.botBid] as const) }
  }).reverse()
}

const context = (rivalCards: number[], prize: number, unrevealed: number[], carried = 0): BidContext => ({ rivalCards, prize, carried, unrevealed })

describe('habit hypotheses', () => {
  it('guess uniformly with no bids, then learn a habit', () => {
    const habit = new HabitHypothesis(HABITS[2])
    const hand = [1, 4, 7, 10, 13]
    const position = context(hand, 2, [5, 8, 11, 12])
    expect([...habit.predict(position)]).toEqual(hand.map(() => 0.2))
    for (let i = 0; i < 6; i += 1) habit.add(position, 1, 1)
    const learned = habit.predict(position)
    expect(learned.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1, 12)
    expect(learned[0]).toBeGreaterThan(0.8)
  })

  it('carry a rank habit over to other hands, and forget the match in progress on reset', () => {
    const habit = new HabitHypothesis(HABITS[3])
    habit.add(context([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], 1, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]), 1, 1)
    habit.settle()
    // The lowest card on the lowest prize, though both are different cards now.
    const later = context([3, 6, 9, 12], 4, [7, 10, 13])
    const before = habit.predict(later)
    expect(Math.max(...before)).toBe(before[0])
    habit.add(later, 12, 1)
    habit.add(later, 12, 1)
    expect(habit.size).toBe(3)
    habit.reset()
    expect(habit.size).toBe(1)
    expect([...habit.predict(later)]).toEqual([...before])
  })
})

describe('player profile', () => {
  it('keeps the equilibrium share and a floor of the prior, and sums to 1', () => {
    const profile = new PlayerProfile(exploit, playerBids(history(hoarder, [1, 2, 3, 4, 5])))
    const priors = profile.priors
    expect(priors).toHaveLength(exploit.hypotheses.length + HABITS.length)
    expect(priors.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1, 9)
    expect(priors.every((value) => value > 0)).toBe(true)
    const total = exploit.hypotheses.reduce((sum, hypothesis) => sum + hypothesis.prior, 0)
    const equilibrium = exploit.hypotheses.filter((hypothesis) => hypothesis.kind === 'equilibrium').reduce((sum, hypothesis) => sum + hypothesis.prior / total, 0)
    // Each learned prior is at least FLOOR of its prior among the learnable hypotheses (the file's others plus the habits, 0.05 each).
    const learnableTotal = 1 - equilibrium + 0.05 * HABITS.length
    exploit.hypotheses.forEach((hypothesis, h) => {
      if (hypothesis.kind === 'equilibrium') expect(priors[h]).toBeCloseTo(hypothesis.prior / total, 12)
      else expect(priors[h]).toBeGreaterThanOrEqual((1 - equilibrium) * FLOOR * (hypothesis.prior / total / learnableTotal) * (1 - 1e-9))
    })
  })

  it('puts a hoarder on the habits and an exact prize-matcher on the matching hypothesis', () => {
    const habits = exploit.hypotheses.length
    const hoarding = new PlayerProfile(exploit, playerBids(history(hoarder, [1, 2, 3, 4, 5, 6])))
    const habitMass = hoarding.priors.slice(habits).reduce((sum, value) => sum + value, 0)
    expect(habitMass).toBeGreaterThan(0.5)

    const matching = new PlayerProfile(exploit, playerBids(history((state) => state.currentPrize!, [1, 2, 3, 4, 5, 6])))
    let best = 0
    matching.priors.forEach((value, h) => {
      if (value > matching.priors[best]) best = h
    })
    expect(exploit.hypotheses[best]).toMatchObject({ kind: 'value', prizeWeight: 1, carryWeight: 0, offset: 0, noise: 0.6 })
    expect(Number.isNaN(matching.evidence[exploit.hypotheses.findIndex((hypothesis) => hypothesis.kind === 'equilibrium')])).toBe(true)
  })
})

describe('Echo', () => {
  const opening = (prize: Rank): SearchPosition => {
    const unrevealed = ([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] as Rank[]).filter((card) => card !== prize)
    const all = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] as Rank[]
    return { round: 1, own: all, rival: all, unrevealed, prize, carried: 0, ownScore: 0, rivalScore: 0 }
  }

  it('plays exactly like the Expert before it has seen the player', () => {
    const echo = new ExpertEngine(expert)
    const sable = new ExpertEngine(expert)
    echo.adapt(null)
    for (const prize of [2, 7, 13] as Rank[]) {
      expect([...echo.decide(opening(prize)).strategy]).toEqual([...sable.decide(opening(prize)).strategy])
    }
    const engine = createEngine(buffer, 'adaptive')
    expect(engine).toBeInstanceOf(AdaptiveEngine)
    expect(engine.kind).toBe('adaptive')
    expect((engine as AdaptiveEngine).learn([])).toBeNull()
    expect(engineForModel(expert).kind).toBe('exploit')
  })

  it('gets more from a hoarder in round 1 once it has studied them', () => {
    const echo = new ExpertEngine(expert)
    echo.adapt(new PlayerProfile(exploit, playerBids(history(hoarder, [1, 2, 3, 4, 5, 6, 7, 8]))))
    const sable = new ExpertEngine(expert)
    let gain = 0
    for (const prize of [1, 2, 3, 5, 10, 12, 13] as Rank[]) {
      const matrix = expert.header.search!.openingMatrices![prize - 1]
      const answer = prize >= 9 ? 12 : 0
      const value = (strategy: Float64Array) => strategy.reduce((sum, share, i) => sum + share * matrix[i][answer], 0)
      const echoValue = value(echo.decide(opening(prize)).strategy)
      const sableValue = value(sable.decide(opening(prize)).strategy)
      gain += echoValue - sableValue
    }
    expect(gain).toBeGreaterThan(0.05)
  })

  it('learns from the bids of the match in progress, and forgets them at the next match', () => {
    const profile = new PlayerProfile(exploit, [] as PlayerBid[])
    const echo = new ExpertEngine(expert)
    echo.adapt(profile)
    let state = startMatch(99)
    const position = (match: MatchState): SearchPosition => ({
      round: match.round, own: match.remainingBotBids, rival: match.remainingHumanBids, unrevealed: match.remainingPrizes,
      prize: match.currentPrize!, carried: match.carriedPot, ownScore: match.botScore, rivalScore: match.humanScore,
    })
    for (let round = 0; round < 3; round += 1) {
      echo.decide(position(state))
      state = applyBidPair(state, Math.min(...state.remainingHumanBids) as Rank, Math.max(...state.remainingBotBids) as Rank)
    }
    echo.decide(position(state))
    expect(profile.extras[0].size).toBe(3)
    echo.decide(position(startMatch(100)))
    expect(profile.extras[0].size).toBe(0)
  })
})

describe('Python twin (plan 6.11)', () => {
  // contracts/fixtures/adaptive-parity.json, written by training/gops_rl/adaptive.py: the probe of
  // Echo's exploitability plays the Python twin, so it must play what the browser plays.
  const records = fixture.history.map((match) => ({ seed: match.seed, bids: match.bids.map(([player, rival]) => [player as Rank, rival as Rank] as const) }))

  it('learns the same profile from a saved history', () => {
    expect(fixture.file).toBe('expert-v2.gmlp')
    const bids = playerBids(records)
    expect(bids.length).toBe(fixture.profile.bids)
    const profile = new PlayerProfile(exploit, bids)
    expect(profile.priors.length).toBe(fixture.profile.priors.length)
    profile.priors.forEach((prior, h) => expect(Math.abs(prior - fixture.profile.priors[h])).toBeLessThan(fixture.priorTolerance))
    profile.evidence.forEach((evidence, h) => {
      const expected = fixture.profile.evidence[h]
      if (expected === null) expect(evidence).toBeNaN()
      else expect(Math.abs(evidence - expected)).toBeLessThan(fixture.evidenceTolerance)
    })
  })

  it('replays every Echo game round by round: budgets and strategies match Python', () => {
    let strategyDifference = 0
    let budgetDifference = 0
    for (const game of fixture.games) {
      const engine = new ExpertEngine(expert)
      engine.adapt(new PlayerProfile(exploit, playerBids(records)))
      for (const round of game.rounds) {
        const decision = engine.decide(positionFromObservation(round.observation))
        expect([...decision.cards]).toEqual(round.cards)
        round.strategy.forEach((chance, index) => (strategyDifference = Math.max(strategyDifference, Math.abs(decision.strategy[index] - chance))))
        budgetDifference = Math.max(budgetDifference, Math.abs(decision.budget - round.budget))
      }
    }
    expect(strategyDifference).toBeLessThan(fixture.strategyTolerance)
    expect(budgetDifference).toBeLessThan(fixture.budgetTolerance)
    // The games exploit what Echo learned: a budget grows well past the starting one.
    expect(Math.max(...fixture.games.flatMap((game) => game.rounds.map((round) => round.budget)))).toBeGreaterThan(0.5)
  })
})
