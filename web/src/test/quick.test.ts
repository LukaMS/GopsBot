// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import fixture from '../../../contracts/fixtures/quick-games.json'
import { manifestDeckSize, modelFor, modelsFolder } from '../bot/catalogue'
import { createEngine } from '../bot/engines'
import { ExpertEngine } from '../bot/exploit'
import { parseMlp } from '../bot/mlp'
import { positionFromObservation, searchStrategy } from '../bot/search'
import type { ModelManifest } from '../bot/types'
import { challengeUrl, parseChallenge } from '../game/challenge'
import { applyBidPair, deckRanks, shuffledPrizes, startMatch, totalPoints, type DeckSize, type MatchState, type Rank } from '../game/engine'
import { encodeBotObservation } from '../game/observation'
import { reviewPositions } from '../game/review'
import {
  fullGames,
  loadMatchInProgress,
  loadPlayerData,
  recordMatch,
  saveDeckPreference,
  saveMatchInProgress,
} from '../game/storage'
import { matchOutlook, pointsInPlay, prizeStatuses } from '../game/table'

const models = resolve(__dirname, '../../public/models')

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

function readManifest(deckSize: DeckSize): ModelManifest {
  return JSON.parse(readFileSync(resolve(models, modelsFolder(deckSize).replace(/^models\//, ''), 'manifest.json'), 'utf-8')) as ModelManifest
}

function play(match: (typeof fixture.matches)[number]): MatchState {
  return match.humanBids.reduce((state, human, index) => applyBidPair(state, human, match.botBids[index]), startMatch(match.seed, match.deckSize))
}

describe('quick games: rules (plan 6.7)', () => {
  it('deals and scores the Python fixture’s 9- and 7-card matches, with the same observations every round', () => {
    expect(fixture.matches.map((match) => match.deckSize)).toEqual([9, 7])
    for (const match of fixture.matches) {
      expect(shuffledPrizes(match.seed, match.deckSize)).toEqual(match.prizeOrder)
      let state = startMatch(match.seed, match.deckSize)
      expect(state.remainingHumanBids).toEqual(deckRanks(match.deckSize))
      match.rounds.forEach((round, index) => {
        expect(state.round).toBe(round.round)
        // Both sides store float32 values, so they must agree exactly.
        expect([...encodeBotObservation(state, 1)]).toEqual([...new Float32Array(round.bot.v1)])
        expect([...encodeBotObservation(state, 2)]).toEqual([...new Float32Array(round.bot.v2)])
        state = applyBidPair(state, match.humanBids[index], match.botBids[index])
      })
      expect(state.phase).toBe('complete')
      expect(state.round).toBe(match.deckSize)
      expect({ humanScore: state.humanScore, botScore: state.botScore, carriedPot: state.carriedPot, winner: state.winner }).toEqual(match.expected)
      expect(state.history.some((round) => round.winner === 'tie')).toBe(true)
    }
  })

  it('refuses cards outside the deck and decks it can’t deal', () => {
    expect(() => applyBidPair(startMatch(1, 7), 8, 1)).toThrow(/not available/)
    expect(() => startMatch(1, 1)).toThrow(/2 to 13/)
    expect(() => startMatch(1, 14)).toThrow(/2 to 13/)
    expect(startMatch(5).deckSize).toBe(13)
    expect(shuffledPrizes(42)).toEqual(shuffledPrizes(42, 13))
  })

  it('counts points, prizes and clinches against the deal’s own total', () => {
    expect([totalPoints(13), totalPoints(9), totalPoints(7)]).toEqual([91, 45, 28])
    expect(pointsInPlay(10, 4, 7)).toBe(14)
    // 7 cards total 28, an even number: a lead equal to the points left can still end level.
    expect(matchOutlook(14, 0, 7)).toBe('open')
    expect(matchOutlook(15, 0, 7)).toBe('human-clinched')
    expect(matchOutlook(0, 24, 9)).toBe('bot-clinched')
    expect([...prizeStatuses([], 3, false, 7).keys()]).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  it('replays a quick match for the coach from its own deck', () => {
    const state = play(fixture.matches[1])
    const positions = reviewPositions(state)
    expect(positions).toHaveLength(7)
    expect(positions[0].position.own).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(positions.at(-1)?.position.own).toHaveLength(1)
  })
})

describe('quick games: shipped tiers', () => {
  for (const deckSize of [9, 7] as const) {
    it(`the ${deckSize}-card manifest lists four tiers for its deck, and every file loads as its engine`, () => {
      const manifest = readManifest(deckSize)
      expect(manifestDeckSize(manifest)).toBe(deckSize)
      expect(manifest.models.map((entry) => [entry.difficulty, entry.engine])).toEqual([
        ['beginner', 'persona'],
        ['casual', 'persona'],
        ['skilled', 'persona'],
        ['expert', 'exploit'],
      ])
      // Echo plays full games only.
      expect(modelFor(manifest, 'adaptive')).toBeNull()
      const match = fixture.matches.find((item) => item.deckSize === deckSize)!
      for (const entry of manifest.models) {
        const bytes = readFileSync(resolve(models, `quick${deckSize}`, entry.file))
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sha256)
        const engine = createEngine(toArrayBuffer(bytes), undefined, deckSize)
        expect(engine.kind).toBe(entry.engine)
        expect(engine.deckSize).toBe(deckSize)
        // A search file was trained for one length and refuses another; a persona plays any deck.
        if (entry.engine === 'persona') expect(createEngine(toArrayBuffer(bytes), undefined, 13).deckSize).toBe(13)
        else expect(() => createEngine(toArrayBuffer(bytes), undefined, deckSize === 9 ? 7 : 9)).toThrow(/games, not/)
        let state = startMatch(match.seed, deckSize)
        while (state.phase !== 'complete') {
          const rank = engine.choose(encodeBotObservation(state, 2), state.remainingBotBids, () => 0.5)
          expect(state.remainingBotBids).toContain(rank)
          state = applyBidPair(state, state.remainingHumanBids[0], rank)
        }
      }
    })
  }

  it('the full game’s files refuse quick deals, and Echo stays on the full game', () => {
    const manifest = readManifest(13)
    const bytes = (tier: string) => toArrayBuffer(readFileSync(resolve(models, manifest.models.find((entry) => entry.difficulty === tier)!.file)))
    expect(() => createEngine(bytes('expert'), undefined, 9)).toThrow(/13-card games, not 9/)
    expect(() => createEngine(bytes('casual'), undefined, 7)).toThrow(/13-card games, not 7/)
    expect(() => createEngine(bytes('expert'), 'adaptive', 9)).toThrow(/13-card games, not 9/)
    expect(modelsFolder(13)).toBe('models/')
    expect(modelsFolder(9)).toBe('models/quick9/')
  })

  it('replays every quick Expert game round by round: budgets and strategies match Python', () => {
    expect(fixture.experts.map((expert) => expert.deckSize)).toEqual([9, 7])
    for (const entry of fixture.experts) {
      const bytes = readFileSync(resolve(models, entry.file))
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sha256)
      const model = parseMlp(toArrayBuffer(bytes))
      expect(model.header.search?.deckSize).toBe(entry.deckSize)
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
      expect([...sources].sort()).toEqual(entry.deckSize === 9 ? ['endgame', 'network', 'opening'] : ['endgame', 'opening'])
    }
  })

  it('a quick search model refuses positions from another deal length', () => {
    const entry = fixture.experts.find((expert) => expert.deckSize === 9)!
    const model = parseMlp(toArrayBuffer(readFileSync(resolve(models, entry.file))))
    const full = positionFromObservation(encodeBotObservation(startMatch(3), 2))
    expect(() => searchStrategy(model, full)).toThrow(/for 9 cards/)
    expect(() => new ExpertEngine(model).decide(full)).toThrow(/for 9 cards/)
    expect(() => positionFromObservation(encodeBotObservation(startMatch(3), 2), 9)).toThrow(/card above 9/)
  })
})

describe('quick games: links and storage', () => {
  beforeEach(() => localStorage.clear())

  it('challenge links carry a quick game’s length, and drop bad or Echo ones', () => {
    expect(parseChallenge('?seed=42&tier=casual&cards=9')).toEqual({ seed: 42, tier: 'casual', deckSize: 9 })
    expect(parseChallenge('?seed=42&tier=casual&cards=13')).toEqual({ seed: 42, tier: 'casual' })
    for (const bad of ['?seed=42&tier=casual&cards=8', '?seed=42&tier=casual&cards=', '?seed=42&tier=casual&cards=7.0', '?seed=42&tier=adaptive&cards=7']) {
      expect(parseChallenge(bad)).toBeNull()
    }
    expect(challengeUrl('https://example.test/GopsBot/', { seed: 5, tier: 'expert', deckSize: 7 })).toBe('https://example.test/GopsBot/?seed=5&tier=expert&cards=7')
    expect(challengeUrl('https://example.test/GopsBot/', { seed: 5, tier: 'expert', deckSize: 13 })).toBe('https://example.test/GopsBot/?seed=5&tier=expert')
  })

  it('records a quick game with its length, and keeps it out of the full-game record', () => {
    const quick = play(fixture.matches[0])
    const data = recordMatch(quick, 'skilled', '2.0.0-skilled-deck9')
    expect(data.matches[0]).toMatchObject({ deckSize: 9, seed: 42, result: quick.winner })
    expect(fullGames(data.matches)).toHaveLength(0)
    const full = recordMatch(Array.from({ length: 13 }, (_, i) => i + 1).reduce((state, rank) => applyBidPair(state, rank, rank), startMatch(1)), 'casual', 'v')
    expect(full.matches[0].deckSize).toBeUndefined()
    expect(fullGames(full.matches)).toHaveLength(1)
    // A quick game never counts toward achievements (the first-win badge needs a full win).
    expect(loadPlayerData().achievements.map((unlock) => unlock.id)).not.toContain('first-win')
  })

  it('drops records with a deck size this build doesn’t know', () => {
    localStorage.setItem('gops.player-data.v1', JSON.stringify({
      schemaVersion: 1,
      matches: [
        { id: 'a', playedAt: '2026-12-15T00:00:00Z', difficulty: 'casual', modelVersion: 'v', humanScore: 20, botScore: 8, result: 'human', deckSize: 7 },
        { id: 'b', playedAt: '2026-12-15T00:00:00Z', difficulty: 'casual', modelVersion: 'v', humanScore: 20, botScore: 8, result: 'human', deckSize: 8 },
        { id: 'c', playedAt: '2026-12-15T00:00:00Z', difficulty: 'casual', modelVersion: 'v', humanScore: 50, botScore: 41, result: 'human' },
      ],
    }))
    expect(loadPlayerData().matches.map((item) => item.id)).toEqual(['a', 'c'])
  })

  it('saves the preferred length, defaulting to the full game for older saves', () => {
    expect(loadPlayerData().preferredDeckSize).toBe(13)
    saveDeckPreference(7)
    expect(loadPlayerData().preferredDeckSize).toBe(7)
    localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, preferredDeckSize: 11, matches: [] }))
    expect(loadPlayerData().preferredDeckSize).toBe(13)
  })

  it('resumes a quick game in progress on its own deck, and drops a corrupt length', () => {
    const state = applyBidPair(applyBidPair(startMatch(99, 9), 4, 5), 9, 1)
    saveMatchInProgress(state, 'beginner', 'v')
    const saved = loadMatchInProgress()
    expect(saved?.state.deckSize).toBe(9)
    expect(saved?.state.remainingHumanBids).toEqual([1, 2, 3, 5, 6, 7, 8] as Rank[])
    expect(saved?.state.round).toBe(3)
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({ ...JSON.parse(localStorage.getItem('gops.match-in-progress.v1')!), deckSize: 12 }))
    expect(loadMatchInProgress()).toBeNull()
  })
})
