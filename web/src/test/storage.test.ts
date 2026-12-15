import { applyBidPair, startMatch, type Rank } from '../game/engine'
import { rankFromKey } from '../game/keys'
import {
  clearMatchInProgress,
  clearPlayerData,
  loadMatchInProgress,
  loadPlayerData,
  markCoachSeen,
  markTutorialSeen,
  recordForfeit,
  recordMatch,
  saveMatchInProgress,
  savePreference,
  saveSettings,
} from '../game/storage'

describe('local player data', () => {
  beforeEach(() => localStorage.clear())

  it('uses versioned defaults and persists preferences', () => {
    expect(loadPlayerData()).toMatchObject({ schemaVersion: 1, preferredDifficulty: 'casual', matches: [], settings: { tapToPlay: true } })
    savePreference('expert')
    markTutorialSeen()
    saveSettings({ tapToPlay: false })
    expect(loadPlayerData()).toMatchObject({ preferredDifficulty: 'expert', tutorialSeen: true, settings: { tapToPlay: false } })
    expect(clearPlayerData().preferredDifficulty).toBe('casual')
  })

  it('keeps data saved before settings existed', () => {
    localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, preferredDifficulty: 'skilled', tutorialSeen: true, matches: [] }))
    expect(loadPlayerData()).toMatchObject({ preferredDifficulty: 'skilled', coachSeen: false, settings: { tapToPlay: true } })
    markCoachSeen()
    expect(loadPlayerData().coachSeen).toBe(true)
  })

  it('fills in missing settings and rejects unknown values', () => {
    localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, settings: { tapToPlay: false, revealSpeed: 'warp', cardLabels: 'numbers' }, matches: [] }))
    expect(loadPlayerData().settings).toEqual({ tapToPlay: false, revealSpeed: 'normal', cardLabels: 'numbers', countingAids: true, soundEffects: false })
    saveSettings({ revealSpeed: 'fast', countingAids: false, soundEffects: true })
    expect(loadPlayerData().settings).toMatchObject({ tapToPlay: false, revealSpeed: 'fast', countingAids: false, soundEffects: true })
  })

  it('recovers safely from corrupt browser data', () => {
    localStorage.setItem('gops.player-data.v1', '{broken')
    expect(loadPlayerData().matches).toEqual([])
  })
})

describe('match in progress', () => {
  beforeEach(() => localStorage.clear())

  it('round-trips a match by replaying its bids', () => {
    const state = applyBidPair(applyBidPair(startMatch(42), 13, 1), 2, 9)
    saveMatchInProgress(state, 'skilled', '1.0.0-u40')
    const saved = loadMatchInProgress()
    expect(saved).toMatchObject({ difficulty: 'skilled', modelVersion: '1.0.0-u40' })
    expect(saved?.state).toEqual(state)
  })

  it('drops tampered or finished matches', () => {
    const state = applyBidPair(startMatch(42), 13, 1)
    saveMatchInProgress(state, 'casual', 'v')
    const stored = JSON.parse(localStorage.getItem('gops.match-in-progress.v1')!)
    localStorage.setItem('gops.match-in-progress.v1', JSON.stringify({ ...stored, bids: [[13, 1], [13, 2]] }))
    expect(loadMatchInProgress()).toBeNull()
    expect(localStorage.getItem('gops.match-in-progress.v1')).toBeNull()

    let finished = startMatch(7)
    for (let rank = 1; rank <= 13; rank += 1) finished = applyBidPair(finished, rank, rank)
    saveMatchInProgress(finished, 'casual', 'v')
    expect(loadMatchInProgress()).toBeNull()
  })

  it('records a forfeit as a loss, but discards a match with no rounds played', () => {
    expect(recordForfeit(startMatch(3), 'beginner', 'v').matches).toHaveLength(0)
    const data = recordForfeit(applyBidPair(startMatch(3), 13, 1), 'beginner', 'v')
    expect(data.matches[0]).toMatchObject({ result: 'bot', forfeit: true, difficulty: 'beginner' })
    clearMatchInProgress()
  })

  it('drops malformed match records instead of failing to load', () => {
    const good = { id: '1', playedAt: '2026-01-01', difficulty: 'expert', modelVersion: 'v', humanScore: 50, botScore: 41, result: 'human' }
    localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, matches: [null, 7, { result: 'won' }, good] }))
    expect(loadPlayerData().matches).toEqual([good])
  })

  it('keeps each match’s deal and bids for Echo, and drops malformed ones without losing the result', () => {
    const state = applyBidPair(applyBidPair(startMatch(42), 13, 1), 2, 9)
    const data = recordForfeit(state, 'adaptive', 'v-adaptive')
    expect(data.matches[0]).toMatchObject({ difficulty: 'adaptive', seed: 42, bids: [[13, 1], [2, 9]] })
    expect(loadPlayerData().matches[0]).toEqual(data.matches[0])

    const good = { id: '1', playedAt: '2026-01-01', difficulty: 'expert', modelVersion: 'v', humanScore: 50, botScore: 41, result: 'human' }
    const broken = [{ seed: -1, bids: [] }, { seed: 3, bids: [[0, 1]] }, { seed: 3, bids: 'x' }, { seed: 3.5, bids: [] }, { bids: [[1, 2]] }]
    localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, matches: [...broken.map((fields) => ({ ...good, ...fields })), { ...good, seed: 3, bids: [] }] }))
    expect(loadPlayerData().matches).toEqual([...broken.map(() => good), { ...good, seed: 3, bids: [] }])
    clearMatchInProgress()
  })

  it('keeps working when storage throws (blocked or full)', () => {
    const fail = () => { throw new DOMException('blocked', 'SecurityError') }
    const spies = [
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(fail),
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(fail),
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(fail),
    ]
    try {
      expect(loadMatchInProgress()).toBeNull()
      expect(() => clearMatchInProgress()).not.toThrow()
      expect(clearPlayerData().preferredDifficulty).toBe('casual')
      // Finishing a match still returns the record in memory, so the results screen appears.
      let state = startMatch(4)
      for (let rank = 1; rank <= 13; rank += 1) state = applyBidPair(state, rank as Rank, rank as Rank)
      expect(recordMatch(state, 'casual', 'v').matches[0]).toMatchObject({ result: 'draw' })
    } finally {
      spies.forEach((spy) => spy.mockRestore())
    }
  })
})

describe('achievement records', () => {
  beforeEach(() => localStorage.clear())

  it('saves unlocks with the date of the match that earned them, and keeps them on reload', () => {
    let state = startMatch(4)
    for (let rank = 1; rank <= 13; rank += 1) state = applyBidPair(state, rank as Rank, rank as Rank)
    const data = recordMatch({ ...state, winner: 'human' }, 'casual', 'v')
    const playedAt = data.matches[0].playedAt
    expect(data.matches[0]).toMatchObject({ ties: 13, biggestPot: 0, tookFinalPot: false })
    expect(data.achievements).toEqual([{ id: 'first-win', earnedAt: playedAt }, { id: 'beat-casual', earnedAt: playedAt }])
    expect(loadPlayerData().achievements).toEqual(data.achievements)
  })

  it('treats saves from before achievements as having none, and drops invalid or repeated unlocks', () => {
    localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, matches: [] }))
    expect(loadPlayerData().achievements).toEqual([])
    localStorage.setItem('gops.player-data.v1', JSON.stringify({
      schemaVersion: 1,
      matches: [],
      achievements: [{ id: 'first-win', earnedAt: 'a' }, { id: 'first-win', earnedAt: 'b' }, { id: 'made-up', earnedAt: 'c' }, 'x'],
    }))
    expect(loadPlayerData().achievements).toEqual([{ id: 'first-win', earnedAt: 'a' }])
  })
})

describe('keyboard ranks', () => {
  it('maps card keys and ignores others', () => {
    expect(['a', 'A', '1', '7', '0', 't', 'T', 'j', 'Q', 'k'].map(rankFromKey)).toEqual([1, 1, 1, 7, 10, 10, 10, 11, 12, 13])
    expect(rankFromKey('x')).toBeNull()
    expect(rankFromKey('Enter')).toBeNull()
  })
})
