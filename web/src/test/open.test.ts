// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import fixture from '../../../contracts/fixtures/open-hand.json'
import { manifestDeckSize, manifestPrizeOrder, manifestTieRule, modelFor, modelsFolder } from '../bot/catalogue'
import { EndgameSolver, OrderedEndgameSolver } from '../bot/endgame'
import { createEngine } from '../bot/engines'
import { ExpertEngine } from '../bot/exploit'
import { parseMlp } from '../bot/mlp'
import { encodePosition, modelPrizeOrder, positionFromObservation } from '../bot/search'
import type { ModelManifest } from '../bot/types'
import { challengeUrl, parseChallenge } from '../game/challenge'
import { applyBidPair, shuffledPrizes, startMatch, type DeckSize, type MatchState, type TieRule } from '../game/engine'
import { encodeBotObservation } from '../game/observation'
import { playerPosition, reviewPositions } from '../game/review'
import {
  fullGames,
  loadMatchInProgress,
  loadPlayerData,
  recordMatch,
  saveMatchInProgress,
  savePrizeOrderPreference,
} from '../game/storage'

const models = resolve(__dirname, '../../public/models')

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

function folderOf(deckSize: DeckSize, ties: TieRule, open = true): string {
  return modelsFolder(deckSize, ties, open ? 'open' : 'hidden').replace(/^models\//, '')
}

function readManifest(deckSize: DeckSize, ties: TieRule, open = true): ModelManifest {
  return JSON.parse(readFileSync(resolve(models, folderOf(deckSize, ties, open), 'manifest.json'), 'utf-8')) as ModelManifest
}

function play(match: (typeof fixture.matches)[number]): MatchState {
  return match.humanBids.reduce((state, human, index) => applyBidPair(state, human, match.botBids[index]), startMatch(match.seed, match.deckSize, match.ties as TieRule, 'open'))
}

describe('open hand: rules and observations (plan 6.7)', () => {
  it('plays the Python fixture’s matches with the order face up, and v3 lists it round by round', () => {
    expect(fixture.matches.map((match) => [match.deckSize, match.ties])).toEqual([[13, 'carry'], [7, 'discard']])
    for (const match of fixture.matches) {
      expect(shuffledPrizes(match.seed, match.deckSize)).toEqual(match.prizeOrder)
      let state = startMatch(match.seed, match.deckSize, match.ties as TieRule, 'open')
      expect(state.prizeOrder).toBe('open')
      expect([state.currentPrize, ...state.remainingPrizes]).toEqual(match.prizeOrder)
      match.rounds.forEach((round, index) => {
        expect(state.round).toBe(round.round)
        const observation = encodeBotObservation(state, 3)
        // Both sides store float32 values, so they must agree exactly.
        expect([...observation]).toEqual([...new Float32Array(round.bot)])
        const position = positionFromObservation(observation, match.deckSize)
        expect(position.order).toEqual(state.remainingPrizes)
        expect(position.order).toEqual(match.prizeOrder.slice(index + 1))
        expect(position).toEqual({ ...playerPositionFromBot(state), order: [...state.remainingPrizes] })
        state = applyBidPair(state, match.humanBids[index], match.botBids[index])
      })
      expect({ humanScore: state.humanScore, botScore: state.botScore }).toEqual(match.expected)
    }
  })

  it('plays exactly as a hidden-order game; only what is known differs', () => {
    const match = fixture.matches[0]
    const hidden = match.humanBids.reduce((state, human, index) => applyBidPair(state, human, match.botBids[index]), startMatch(match.seed, 13))
    const open = play(match)
    expect(open.history).toEqual(hidden.history)
    expect(hidden.prizeOrder).toBe('hidden')
    // States saved before open hand have no prizeOrder; they are hidden-order games.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { prizeOrder, ...older } = startMatch(42)
    expect(() => encodeBotObservation(older as MatchState, 3)).toThrow(/open-hand/)
    expect(() => startMatch(42, 13, 'carry', 'peek' as never)).toThrow(/prize order/)
  })

  it('round-trips a position with its order through the v3 encoding, and rejects a bad order', () => {
    const state = applyBidPair(startMatch(5, 9, 'carry', 'open'), 3, 4)
    const position = playerPosition(state)
    expect(position.order).toEqual(state.remainingPrizes)
    const encoded = encodePosition(position, 72, 9)
    expect(positionFromObservation(encoded, 9)).toEqual({ ...position, unrevealed: [...position.unrevealed].sort((a, b) => a - b) })
    expect(positionFromObservation(encodePosition(position, 60, 9), 9).order).toBeUndefined()
    const broken = Float64Array.from(encoded)
    broken[60] = broken[61]
    expect(() => positionFromObservation(broken, 9)).toThrow(/prize order/)
  })

  it('replays an open match for the coach with the order known', () => {
    const match = play(fixture.matches[1])
    const positions = reviewPositions(match)
    expect(positions).toHaveLength(7)
    positions.forEach((item, index) => expect(item.position.order).toEqual(fixture.matches[1].prizeOrder.slice(index + 1)))
    expect(reviewPositions(applyBidPair(startMatch(3), 1, 2))[0].position.order).toBeUndefined()
  })

  it('solves the Python fixture’s known-order endgames', () => {
    expect(fixture.endgames.length).toBeGreaterThan(15)
    const solvers = new Map<string, OrderedEndgameSolver>()
    for (const item of fixture.endgames) {
      const id = `${item.reward}:${item.tiebreak}:${item.ties}`
      if (!solvers.has(id)) solvers.set(id, new OrderedEndgameSolver(item.reward as 'win_loss' | 'margin', item.tiebreak, 13, item.ties as TieRule))
      const solver = solvers.get(id)!
      const solution = solver.solve(item.own, item.rival, item.order, item.pot, item.margin)
      expect([...solution.cards]).toEqual(item.cards)
      expect(Math.abs(solution.value - item.value)).toBeLessThan(1e-9)
      solution.strategy.forEach((p, i) => expect(Math.abs(p - item.strategy[i])).toBeLessThan(fixture.endgameStrategyTolerance))
      const payoff = solver.payoff(item.own, item.rival, item.order, item.pot, item.margin)
      payoff.forEach((row, i) => row.forEach((value, j) => expect(Math.abs(value - item.payoff[i][j])).toBeLessThan(1e-9)))
    }
    // Knowing the order changes the values somewhere, so the fixture really tests it.
    const hidden = new EndgameSolver('win_loss', 1e-3, 13)
    const differs = fixture.endgames.some((item) => item.reward === 'win_loss' && item.ties === 'carry'
      && Math.abs(hidden.solve(item.own, item.rival, item.order, item.pot, item.margin).value - item.value) > 1e-6)
    expect(differs).toBe(true)
    expect(() => new OrderedEndgameSolver('win_loss').solve([1, 2], [1, 2], [], 3, 0)).toThrow(/face-down/)
  })

  it('names a models folder for every length, rule and order', () => {
    expect(modelsFolder(13, 'carry', 'open')).toBe('models/open/')
    expect(modelsFolder(13, 'discard', 'open')).toBe('models/discard-open/')
    expect(modelsFolder(9, 'carry', 'open')).toBe('models/quick9-open/')
    expect(modelsFolder(7, 'discard', 'open')).toBe('models/quick7-discard-open/')
    expect(modelsFolder(9, 'discard')).toBe('models/quick9-discard/')
    expect(modelsFolder()).toBe('models/')
  })
})

/** The bot's view of a position as `positionFromObservation` gives it, built from the state directly. */
function playerPositionFromBot(state: MatchState) {
  return {
    round: state.round,
    own: [...state.remainingBotBids],
    rival: [...state.remainingHumanBids],
    unrevealed: [...state.remainingPrizes].sort((a, b) => a - b),
    prize: state.currentPrize,
    carried: state.carriedPot,
    ownScore: state.botScore,
    rivalScore: state.humanScore,
  }
}

const OPEN_DEALS = [
  [13, 'carry'], [9, 'carry'], [7, 'carry'], [13, 'discard'], [9, 'discard'], [7, 'discard'],
] as const

describe('open hand: shipped tiers', () => {
  const shipped = OPEN_DEALS.filter(([deckSize, ties]) => existsSync(resolve(models, folderOf(deckSize, ties), 'manifest.json')))

  it('ships tiers for every length and tie rule', () => {
    expect(shipped).toEqual(OPEN_DEALS)
  })

  for (const [deckSize, ties] of shipped) {
    it(`the ${deckSize}-card ${ties} open-hand manifest lists four tiers, and only its Expert reads the order`, () => {
      const manifest = readManifest(deckSize, ties)
      expect(manifestDeckSize(manifest)).toBe(deckSize)
      expect(manifestTieRule(manifest)).toBe(ties)
      expect(manifestPrizeOrder(manifest)).toBe('open')
      expect(modelFor(manifest, 'adaptive')).toBeNull()
      for (const entry of manifest.models) {
        const bytes = readFileSync(resolve(models, folderOf(deckSize, ties), entry.file))
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sha256)
        const engine = createEngine(toArrayBuffer(bytes), undefined, deckSize, ties, 'open')
        expect(engine.kind).toBe(entry.engine)
        if (entry.difficulty === 'expert') {
          expect(entry.observationVersion).toBe(3)
          expect(engine.prizeOrder).toBe('open')
          expect(() => createEngine(toArrayBuffer(bytes), undefined, deckSize, ties, 'hidden')).toThrow(/open-hand games only/)
        } else {
          expect(entry.observationVersion).toBeLessThan(3)
          expect(engine.prizeOrder).toBeUndefined()
        }
        let state = startMatch(23, deckSize, ties, 'open')
        while (state.phase !== 'complete') {
          const rank = engine.choose(encodeBotObservation(state, entry.observationVersion as 1 | 2 | 3), state.remainingBotBids, () => 0.5)
          expect(state.remainingBotBids).toContain(rank)
          state = applyBidPair(state, state.remainingHumanBids[0], rank)
        }
      }
    }, 60000)
  }

  it('a hidden-order Expert refuses an open-hand game', () => {
    const manifest = readManifest(13, 'carry', false)
    const expert = manifest.models.find((entry) => entry.difficulty === 'expert')!
    const bytes = toArrayBuffer(readFileSync(resolve(models, expert.file)))
    expect(modelPrizeOrder(parseMlp(bytes))).toBe('hidden')
    expect(() => createEngine(bytes, undefined, 13, 'carry', 'open')).toThrow(/does not play open-hand games/)
    expect(() => createEngine(bytes, 'adaptive', 13, 'carry', 'open')).toThrow(/does not play open-hand games/)
  })

  it('replays every open-hand Expert game round by round: budgets and strategies match Python', () => {
    expect(fixture.experts.map((expert) => [expert.deckSize, expert.ties])).toEqual(shipped.map(([deckSize, ties]) => [deckSize, ties]))
    for (const entry of fixture.experts) {
      const bytes = readFileSync(resolve(models, entry.file))
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sha256)
      const model = parseMlp(toArrayBuffer(bytes))
      expect(model.header.search?.prizeOrder).toBe('open')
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
      // Round 1 is searched (no openings: it depends on the whole order).
      expect(sources.has('endgame') && sources.has('network') && !sources.has('opening')).toBe(true)
    }
  }, 120000)
})

describe('open hand: links and storage', () => {
  beforeEach(() => localStorage.clear())

  it('challenge links carry the order, and drop bad or Echo ones', () => {
    const open = parseChallenge('?seed=42&tier=expert&cards=9&ties=discard&order=open')
    expect(open).toEqual({ seed: 42, tier: 'expert', deckSize: 9, tieRule: 'discard', prizeOrder: 'open' })
    expect(new URL(challengeUrl('https://example.test/GopsBot/?x=1#y', open!)).search).toBe('?seed=42&tier=expert&cards=9&ties=discard&order=open')
    expect(parseChallenge('?seed=42&tier=casual&order=hidden')).toEqual({ seed: 42, tier: 'casual' })
    expect(parseChallenge('?seed=42&tier=casual&order=peek')).toBeNull()
    expect(parseChallenge('?seed=42&tier=adaptive&order=open')).toBeNull()
  })

  it('records an open-hand game with its order, and keeps it out of the main record', () => {
    const data = recordMatch(play(fixture.matches[0]), 'expert', 'test')
    expect(data.matches[0].prizeOrder).toBe('open')
    expect(fullGames(data.matches)).toHaveLength(0)
    const sprint = [1, 2, 3, 4, 5, 6, 7].reduce((state, card) => applyBidPair(state, card, 8 - card), startMatch(1, 7))
    const hidden = recordMatch(sprint, 'casual', 'test')
    expect(hidden.matches[0]).not.toHaveProperty('prizeOrder')
  })

  it('drops records with a prize order this build doesn’t know', () => {
    recordMatch(play(fixture.matches[0]), 'expert', 'test')
    const raw = JSON.parse(localStorage.getItem('gops.player-data.v1')!)
    raw.matches.push({ ...raw.matches[0], prizeOrder: 'peek' })
    localStorage.setItem('gops.player-data.v1', JSON.stringify(raw))
    expect(loadPlayerData().matches).toHaveLength(1)
  })

  it('saves the preferred order, defaulting to hidden for older saves', () => {
    expect(loadPlayerData().preferredPrizeOrder).toBe('hidden')
    expect(savePrizeOrderPreference('open').preferredPrizeOrder).toBe('open')
    expect(loadPlayerData().preferredPrizeOrder).toBe('open')
    const raw = JSON.parse(localStorage.getItem('gops.player-data.v1')!)
    delete raw.preferredPrizeOrder
    localStorage.setItem('gops.player-data.v1', JSON.stringify(raw))
    expect(loadPlayerData().preferredPrizeOrder).toBe('hidden')
  })

  it('resumes an open-hand game with the order face up, and drops a corrupt order', () => {
    const state = applyBidPair(startMatch(8, 9, 'carry', 'open'), 4, 5)
    saveMatchInProgress(state, 'skilled', 'test')
    const resumed = loadMatchInProgress()!
    expect(resumed.state.prizeOrder).toBe('open')
    expect(resumed.state.remainingPrizes).toEqual(state.remainingPrizes)
    const raw = JSON.parse(localStorage.getItem('gops.match-in-progress.v1')!)
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({ ...raw, prizeOrder: 'peek' }))
    expect(loadMatchInProgress()).toBeNull()
  })
})
