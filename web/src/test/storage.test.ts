// @vitest-environment jsdom
import { applyBidPair, startMatch, type Rank } from '../game/engine'
import { rankFromKey } from '../game/keys'
import { dailyKey } from '../game/daily'
import {
  achievementsEarnedSince,
  clearFriendMatch,
  clearMatchInProgress,
  clearPlayerData,
  leaveFriendRoom,
  loadFriendMatch,
  loadMatchInProgress,
  loadPlayerData,
  markCoachSeen,
  markTutorialSeen,
  recordDaily,
  recordForfeit,
  recordMatch,
  saveFriendMatch,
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

  it('keeps a name for friends only if it is one they could be shown', () => {
    expect(loadPlayerData().settings.playerName).toBeUndefined()
    saveSettings({ playerName: 'Ana' })
    expect(loadPlayerData().settings.playerName).toBe('Ana')
    saveSettings({ playerName: undefined })
    expect('playerName' in loadPlayerData().settings).toBe(false)
    for (const playerName of [7, '  ', 'a name that is far too long', 'evil\u202Eeman']) {
      localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, settings: { playerName }, matches: [] }))
      expect('playerName' in loadPlayerData().settings).toBe(false)
    }
  })

  it('fills in missing settings and rejects unknown values', () => {
    localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, settings: { tapToPlay: false, revealSpeed: 'warp', cardLabels: 'numbers' }, matches: [] }))
    expect(loadPlayerData().settings).toEqual({ tapToPlay: false, revealSpeed: 'normal', cardLabels: 'numbers', helpers: false, soundEffects: false })
    saveSettings({ revealSpeed: 'fast', helpers: true, soundEffects: true })
    expect(loadPlayerData().settings).toMatchObject({ tapToPlay: false, revealSpeed: 'fast', helpers: true, soundEffects: true })
  })

  it('starts with the helpers off, for a save from when they were on by default too', () => {
    expect(loadPlayerData().settings.helpers).toBe(false)
    localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, settings: { tapToPlay: true, countingAids: true }, matches: [] }))
    expect(loadPlayerData().settings.helpers).toBe(false)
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

describe('achievements earned by a finished match (plan 6.10)', () => {
  beforeEach(() => localStorage.clear())

  it('names only what the match earned on the first save after an update, not the backfill', () => {
    // A save from before 6.9: one win over Juno, no unlocks stored.
    localStorage.setItem('gops.player-data.v1', JSON.stringify({
      schemaVersion: 1,
      matches: [{ id: 'old', playedAt: '2026-12-01T00:00:00.000Z', difficulty: 'casual', modelVersion: 'v', humanScore: 46, botScore: 20, result: 'human' }],
    }))
    const before = loadPlayerData()
    let state = startMatch(4)
    for (let rank = 1; rank <= 13; rank += 1) state = applyBidPair(state, rank as Rank, rank as Rank)
    const after = recordMatch({ ...state, winner: 'human' }, 'beginner', 'v')
    expect(after.achievements.map((unlock) => unlock.id)).toEqual(['first-win', 'beat-beginner', 'beat-casual'])
    expect(achievementsEarnedSince(before, after).map((item) => item.id)).toEqual(['beat-beginner'])
  })

  it('includes a badge the daily result earns, saved after the match', () => {
    const now = new Date()
    const day = (offset: number) => dailyKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset))
    const result = (date: string) => ({ date, result: 'bot' as const, humanScore: 20, botScore: 46, rounds: 'LLLLLLLLLLLLL' })
    // Six daily deals in a row up to yesterday, newest first.
    localStorage.setItem('gops.player-data.v1', JSON.stringify({ schemaVersion: 1, matches: [], daily: [1, 2, 3, 4, 5, 6].map((offset) => result(day(offset))) }))
    const before = loadPlayerData()
    let state = startMatch(4)
    for (let rank = 1; rank <= 13; rank += 1) state = applyBidPair(state, rank as Rank, rank as Rank)
    recordMatch(state, 'beginner', 'v')
    const after = recordDaily(result(day(0)))
    expect(achievementsEarnedSince(before, after).map((item) => item.id)).toEqual(['daily-streak'])
  })
})

describe('keyboard ranks', () => {
  it('maps card keys and ignores others', () => {
    expect(['a', 'A', '1', '7', '0', 't', 'T', 'j', 'Q', 'k'].map(rankFromKey)).toEqual([1, 1, 1, 7, 10, 10, 10, 11, 12, 13])
    expect(rankFromKey('x')).toBeNull()
    expect(rankFromKey('Enter')).toBeNull()
  })
})

describe('the saved friend match', () => {
  const KEY = 'gops.friend-match.v1'
  const token = 'a'.repeat(32)
  const secrets = { seed: { game: 0, half: 'b'.repeat(32) }, bid: { game: 0, round: 3, bid: 7 as Rank, nonce: 'c'.repeat(32) } }
  const playing = { room: 'K7MW3P', token, secrets, status: 'playing' as const, friend: 'Ben', table: { round: 3, deckSize: 7, mine: 5, theirs: 2 } }
  const change = (fields: object) => localStorage.setItem(KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(KEY) ?? '{}'), ...fields }))
  beforeEach(() => localStorage.clear())

  it('comes back whole', () => {
    expect(loadFriendMatch()).toBeNull()
    saveFriendMatch(playing)
    expect(loadFriendMatch()).toEqual({ ...playing, savedAt: expect.any(String) })
  })

  it('is forgotten once the relay has deleted the room', () => {
    saveFriendMatch(playing)
    expect(loadFriendMatch(Date.now() + 23 * 3_600_000)).not.toBeNull()
    expect(loadFriendMatch(Date.now() + 25 * 3_600_000)).toBeNull()
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it.each([{ schemaVersion: 2 }, { token: 'short' }, { room: 7 }, { status: 'lost' }, { savedAt: 'never' }])('is dropped when it can’t be used: %o', (fields) => {
    saveFriendMatch(playing)
    change(fields)
    expect(loadFriendMatch()).toBeNull()
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('keeps the seat when only a detail is damaged', () => {
    saveFriendMatch(playing)
    change({ secrets: { seed: 'x', bid: { ...secrets.bid, nonce: 'x' } }, table: { round: 'x' }, friend: 7 })
    expect(loadFriendMatch()).toEqual({ savedAt: expect.any(String), room: 'K7MW3P', token, status: 'playing', secrets: { seed: null, bid: null }, friend: '' })
  })

  it('remembers leaving a lobby on purpose, but never gives up a match that way', () => {
    saveFriendMatch(playing)
    leaveFriendRoom('K7MW3P')
    expect(loadFriendMatch()?.left).toBeUndefined()
    saveFriendMatch({ ...playing, status: 'lobby' })
    leaveFriendRoom('ABC234')
    expect(loadFriendMatch()?.left).toBeUndefined()
    leaveFriendRoom('K7MW3P')
    expect(loadFriendMatch()).toMatchObject({ left: true, token })
  })

  it('goes when its own room is gone, and with the local data', () => {
    saveFriendMatch(playing)
    clearFriendMatch('ABC234')
    expect(loadFriendMatch()).not.toBeNull()
    clearFriendMatch('K7MW3P')
    expect(loadFriendMatch()).toBeNull()
    saveFriendMatch(playing)
    clearPlayerData()
    expect(localStorage.getItem(KEY)).toBeNull()
  })
})
