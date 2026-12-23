// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import fixture from '../../../contracts/fixtures/ties-discard.json'
import { manifestDeckSize, manifestTieRule, modelFor, modelsFolder } from '../bot/catalogue'
import { EndgameSolver } from '../bot/endgame'
import { createEngine } from '../bot/engines'
import { ExpertEngine } from '../bot/exploit'
import { parseMlp } from '../bot/mlp'
import { modelTies, positionFromObservation } from '../bot/search'
import { parsePersonaFile, personaDistribution, playDistribution } from '../bot/tiers'
import type { ModelManifest } from '../bot/types'
import { challengeUrl, parseChallenge } from '../game/challenge'
import { applyBidPair, shuffledPrizes, startMatch, type DeckSize, type MatchState, type Rank } from '../game/engine'
import { encodeBotObservation } from '../game/observation'
import { keyMoments, roundOutcome } from '../game/recap'
import { reviewPositions } from '../game/review'
import {
  fullGames,
  loadMatchInProgress,
  loadPlayerData,
  recordMatch,
  saveMatchInProgress,
  saveTieRulePreference,
} from '../game/storage'
import { carriedPrizes, discardedPoints, matchOutlook, pointsInPlay, prizeStatuses } from '../game/table'

const models = resolve(__dirname, '../../public/models')

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

function readManifest(deckSize: DeckSize, discard = true): ModelManifest {
  return JSON.parse(readFileSync(resolve(models, modelsFolder(deckSize, discard ? 'discard' : 'carry').replace(/^models\//, ''), 'manifest.json'), 'utf-8')) as ModelManifest
}

function play(match: (typeof fixture.matches)[number]): MatchState {
  return match.humanBids.reduce((state, human, index) => applyBidPair(state, human, match.botBids[index]), startMatch(match.seed, match.deckSize, 'discard'))
}

describe('ties discard: rules (plan 6.7)', () => {
  it('plays the Python fixture’s matches round by round: results and observations', () => {
    expect(fixture.matches.map((match) => match.deckSize)).toEqual([13, 7])
    for (const match of fixture.matches) {
      expect(shuffledPrizes(match.seed, match.deckSize)).toEqual(match.prizeOrder)
      let state = startMatch(match.seed, match.deckSize, 'discard')
      expect(state.tieRule).toBe('discard')
      match.rounds.forEach((round, index) => {
        expect(state.round).toBe(round.round)
        expect(state.carriedPot).toBe(0)
        // Both sides store float32 values, so they must agree exactly.
        expect([...encodeBotObservation(state, 1)]).toEqual([...new Float32Array(round.bot.v1)])
        expect([...encodeBotObservation(state, 2)]).toEqual([...new Float32Array(round.bot.v2)])
        state = applyBidPair(state, match.humanBids[index], match.botBids[index])
        const result = state.history.at(-1)!
        expect({ potValue: result.potValue, winner: result.winner, awarded: result.awarded, carriedAfter: result.carriedAfter, scores: [result.humanScore, result.botScore] })
          .toEqual({ potValue: round.potValue, winner: round.winner, awarded: round.awarded, carriedAfter: round.carriedAfter, scores: round.scores })
      })
      expect({ humanScore: state.humanScore, botScore: state.botScore, winner: state.winner }).toEqual(match.expected)
      expect(state.carriedPot).toBe(0)
      expect(state.history.filter((round) => round.winner === 'tie').length).toBeGreaterThanOrEqual(3)
    }
  })

  it('carries ties under the standard rule and in states saved before the rule existed', () => {
    const tie = (state: MatchState) => applyBidPair(state, 5, 5)
    expect(tie(startMatch(42)).carriedPot).toBeGreaterThan(0)
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { tieRule, ...older } = startMatch(42)
    expect(tie(older as MatchState).carriedPot).toBeGreaterThan(0)
    expect(() => startMatch(42, 13, 'split' as never)).toThrow(/tie rule/)
  })

  it('takes discarded points out of play, so clinches come sooner', () => {
    const state = play(fixture.matches[0])
    const lost = discardedPoints(state.history)
    expect(lost).toBe(91 - state.humanScore - state.botScore)
    expect(pointsInPlay(state.humanScore, state.botScore, 13, lost)).toBe(0)
    expect(discardedPoints(applyBidPair(startMatch(42), 5, 5).history)).toBe(0)
    // 7 cards: 10 points left of 28 once 8 are discarded, so a lead of 11 has clinched it.
    expect(matchOutlook(11, 0, 7)).toBe('open')
    expect(matchOutlook(11, 0, 7, 8)).toBe('human-clinched')
  })

  it('marks discarded prizes on the strip, never stacks a carry, and describes the ties', () => {
    const state = play(fixture.matches[1])
    const statuses = prizeStatuses(state.history, null, true, 7)
    for (const round of state.history) {
      expect(statuses.get(round.prize)).toBe(round.winner === 'tie' ? 'discarded' : round.winner)
    }
    expect(carriedPrizes(state.history.slice(0, 2))).toEqual([])
    const tie = state.history.find((round) => round.winner === 'tie')!
    expect(roundOutcome(tie, 'Pip')).toBe(`Tie · ${tie.potValue} discarded`)
    expect(keyMoments(state.history).longestCarry).toBeNull()
    // The standard rule still carries and stacks.
    const carried = applyBidPair(startMatch(42), 5, 5)
    expect(carriedPrizes(carried.history)).toEqual([carried.history[0].prize])
    expect(prizeStatuses(carried.history, carried.currentPrize).get(carried.history[0].prize)).toBe('carried')
  })

  it('replays a discard match for the coach under its own rule', () => {
    const positions = reviewPositions(play(fixture.matches[0]))
    expect(positions).toHaveLength(13)
    expect(positions.every((item) => item.position.carried === 0)).toBe(true)
  })

  it('solves the Python fixture’s endgames under the rule', () => {
    expect(fixture.endgames.length).toBeGreaterThan(10)
    const solvers = new Map<string, EndgameSolver>()
    for (const item of fixture.endgames) {
      const id = `${item.reward}:${item.tiebreak}`
      if (!solvers.has(id)) solvers.set(id, new EndgameSolver(item.reward as 'win_loss' | 'margin', item.tiebreak, 13, 'discard'))
      const solver = solvers.get(id)!
      const solution = solver.solve(item.own, item.rival, item.unrevealed, item.pot, item.margin)
      expect([...solution.cards]).toEqual(item.cards)
      expect(Math.abs(solution.value - item.value)).toBeLessThan(fixture.valueTolerance)
      solution.strategy.forEach((p, i) => expect(Math.abs(p - item.strategy[i])).toBeLessThan(fixture.endgameStrategyTolerance))
      const payoff = solver.payoff(item.own, item.rival, item.unrevealed, item.pot, item.margin)
      payoff.forEach((row, i) => row.forEach((value, j) => expect(Math.abs(value - item.payoff[i][j])).toBeLessThan(fixture.valueTolerance)))
    }
    // The standard rule's values differ somewhere, so the fixture really tests the rule.
    const standard = new EndgameSolver('win_loss', 1e-3, 13)
    const differs = fixture.endgames.some((item) => item.reward === 'win_loss'
      && Math.abs(standard.solve(item.own, item.rival, item.unrevealed, item.pot, item.margin).value - item.value) > 1e-6)
    expect(differs).toBe(true)
  })
})

describe('ties discard: shipped tiers', () => {
  for (const deckSize of [13, 9, 7] as const) {
    it(`the ${deckSize}-card discard manifest lists four tiers, and only its Expert is tied to the rule`, () => {
      const manifest = readManifest(deckSize)
      expect(manifestDeckSize(manifest)).toBe(deckSize)
      expect(manifestTieRule(manifest)).toBe('discard')
      expect(modelFor(manifest, 'adaptive')).toBeNull()
      const folder = modelsFolder(deckSize, 'discard').replace(/^models\//, '')
      for (const entry of manifest.models) {
        const bytes = readFileSync(resolve(models, folder, entry.file))
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sha256)
        const engine = createEngine(toArrayBuffer(bytes), undefined, deckSize, 'discard')
        expect(engine.kind).toBe(entry.engine)
        if (entry.difficulty === 'expert') {
          expect(engine.ties).toBe('discard')
          expect(() => createEngine(toArrayBuffer(bytes), undefined, deckSize, 'carry')).toThrow(/ties discard, not carry/)
        } else {
          expect(engine.ties).toBeUndefined()
        }
        let state = startMatch(17, deckSize, 'discard')
        while (state.phase !== 'complete') {
          const rank = engine.choose(encodeBotObservation(state, 2), state.remainingBotBids, () => 0.5)
          expect(state.remainingBotBids).toContain(rank)
          // Copy the bot's card whenever possible, so most rounds tie.
          state = applyBidPair(state, state.remainingHumanBids.includes(rank) ? rank : state.remainingHumanBids[0], rank)
        }
      }
    })
  }

  it('the standard Expert refuses a discard game', () => {
    const manifest = readManifest(13, false)
    const expert = manifest.models.find((entry) => entry.difficulty === 'expert')!
    const bytes = toArrayBuffer(readFileSync(resolve(models, expert.file)))
    expect(modelTies(parseMlp(bytes))).toBe('carry')
    expect(() => createEngine(bytes, undefined, 13, 'discard')).toThrow(/ties carry, not discard/)
    expect(() => createEngine(bytes, 'adaptive', 13, 'discard')).toThrow(/ties carry, not discard/)
    expect(modelsFolder(13, 'discard')).toBe('models/discard/')
    expect(modelsFolder(9, 'discard')).toBe('models/quick9-discard/')
    expect(modelsFolder(7)).toBe('models/quick7/')
  })

  it('replays every discard Expert game round by round: budgets and strategies match Python', () => {
    expect(fixture.experts.map((expert) => expert.deckSize)).toEqual([13, 9, 7])
    for (const entry of fixture.experts) {
      const bytes = readFileSync(resolve(models, entry.file))
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sha256)
      const model = parseMlp(toArrayBuffer(bytes))
      expect(model.header.search?.ties).toBe('discard')
      let strategyDifference = 0
      let budgetDifference = 0
      const sources = new Set<string>()
      for (const game of entry.games) {
        const engine = new ExpertEngine(model)
        expect(game.rounds).toHaveLength(entry.deckSize)
        for (const round of game.rounds) {
          const decision = engine.decide(positionFromObservation(round.observation, entry.deckSize))
          expect([...decision.cards]).toEqual(round.cards)
          for (let i = 0; i < round.strategy.length; i += 1) strategyDifference = Math.max(strategyDifference, Math.abs(decision.strategy[i] - round.strategy[i]))
          budgetDifference = Math.max(budgetDifference, Math.abs(decision.budget - round.budget))
          sources.add(decision.source)
        }
      }
      expect(strategyDifference).toBeLessThan(fixture.strategyTolerance)
      expect(budgetDifference).toBeLessThan(fixture.budgetTolerance)
      expect(sources.has('endgame') && sources.has('opening')).toBe(true)
      if (entry.deckSize > 7) expect(sources.has('network')).toBe(true)
    }
  }, 60000)

  it('plays the recalibrated discard ladders (plan 6.12) as Python does, offsets included', () => {
    expect(fixture.tiers.map((entry) => entry.deckSize)).toEqual([13, 9, 7])
    let difference = 0
    let offsets = 0
    for (const entry of fixture.tiers) {
      const distributions = Object.entries(entry.files).map(([tier, { file, sha256 }]) => {
        const bytes = readFileSync(resolve(models, file))
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(sha256)
        expect(createEngine(toArrayBuffer(bytes), undefined, entry.deckSize, 'discard').kind).toBe(file.endsWith('.json') ? 'persona' : 'policy')
        if (file.endsWith('.json')) {
          const persona = parsePersonaFile(bytes.toString('utf-8'))
          if (persona.offset) offsets += 1
          return [tier, (position: (typeof entry.positions)[number]) => personaDistribution(persona, position.cards, position.prize, position.carried)] as const
        }
        const model = parseMlp(toArrayBuffer(bytes))
        if (model.header.play?.persona?.offset) offsets += 1
        return [tier, (position: (typeof entry.positions)[number]) => playDistribution(model.header.play, model.forward(position.observation).logits, position.cards as Rank[], position.prize, position.carried)] as const
      })
      expect(entry.positions).toHaveLength(4 * entry.deckSize)
      for (const position of entry.positions) {
        for (const [tier, distribution] of distributions) {
          const expected = position[tier as 'beginner' | 'casual' | 'skilled']
          const actual = distribution(position)
          expect(actual).toHaveLength(expected.length)
          for (let i = 0; i < expected.length; i += 1) difference = Math.max(difference, Math.abs(actual[i] - expected[i]))
        }
      }
    }
    expect(difference).toBeLessThan(fixture.distributionTolerance)
    // Skilled bids over the prize at every length, and so does the quick lengths' Casual (the 13-card one only wastes less).
    expect(offsets).toBe(5)
  })
})

describe('ties discard: links and storage', () => {
  beforeEach(() => localStorage.clear())

  it('challenge links carry the rule, and drop bad or Echo ones', () => {
    expect(parseChallenge('?seed=42&tier=casual&ties=discard')).toEqual({ seed: 42, tier: 'casual', tieRule: 'discard' })
    expect(parseChallenge('?seed=42&tier=casual&cards=9&ties=discard')).toEqual({ seed: 42, tier: 'casual', deckSize: 9, tieRule: 'discard' })
    expect(parseChallenge('?seed=42&tier=casual&ties=carry')).toEqual({ seed: 42, tier: 'casual' })
    for (const bad of ['?seed=42&tier=casual&ties=split', '?seed=42&tier=casual&ties=', '?seed=42&tier=adaptive&ties=discard']) {
      expect(parseChallenge(bad)).toBeNull()
    }
    expect(challengeUrl('https://example.test/GopsBot/', { seed: 5, tier: 'expert', deckSize: 7, tieRule: 'discard' })).toBe('https://example.test/GopsBot/?seed=5&tier=expert&cards=7&ties=discard')
  })

  it('records a discard game with its rule, and keeps it out of the main record', () => {
    const state = play(fixture.matches[0])
    const data = recordMatch(state, 'expert', '2.0.0-expert-discard')
    expect(data.matches[0]).toMatchObject({ tieRule: 'discard', seed: 42, result: state.winner })
    expect(data.matches[0].deckSize).toBeUndefined()
    expect(fullGames(data.matches)).toHaveLength(0)
    const standard = recordMatch(Array.from({ length: 13 }, (_, i) => i + 1).reduce((current, rank) => applyBidPair(current, rank, rank), startMatch(1)), 'casual', 'v')
    expect(standard.matches[0].tieRule).toBeUndefined()
  })

  it('drops records with a tie rule this build doesn’t know', () => {
    localStorage.setItem('gops.player-data.v1', JSON.stringify({
      schemaVersion: 1,
      matches: [
        { id: 'a', playedAt: '2026-12-15T00:00:00Z', difficulty: 'casual', modelVersion: 'v', humanScore: 20, botScore: 8, result: 'human', tieRule: 'discard' },
        { id: 'b', playedAt: '2026-12-15T00:00:00Z', difficulty: 'casual', modelVersion: 'v', humanScore: 20, botScore: 8, result: 'human', tieRule: 'split' },
      ],
    }))
    expect(loadPlayerData().matches.map((item) => item.id)).toEqual(['a'])
  })

  it('saves the preferred rule, defaulting to carry for older saves', () => {
    expect(loadPlayerData().preferredTieRule).toBe('carry')
    saveTieRulePreference('discard')
    expect(loadPlayerData().preferredTieRule).toBe('discard')
    localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, preferredTieRule: 'split', matches: [] }))
    expect(loadPlayerData().preferredTieRule).toBe('carry')
  })

  it('resumes a discard game under its rule, and drops a corrupt rule', () => {
    const state = applyBidPair(applyBidPair(startMatch(99, 9, 'discard'), 4, 4), 9, 1)
    saveMatchInProgress(state, 'beginner', 'v')
    const saved = loadMatchInProgress()
    expect(saved?.state.tieRule).toBe('discard')
    expect(saved?.state.deckSize).toBe(9)
    expect(saved?.state.history[0].carriedAfter).toBe(0)
    expect(saved?.state.remainingHumanBids).toEqual([1, 2, 3, 5, 6, 7, 8] as Rank[])
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({ ...JSON.parse(localStorage.getItem('gops.match-in-progress.v1')!), tieRule: 'split' }))
    expect(loadMatchInProgress()).toBeNull()
  })
})
