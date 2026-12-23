// @vitest-environment jsdom
import { startMatch, type Rank } from '../game/engine'
import { friendRows, friendSummary, replayFriendMatch, type FriendMatchSummary } from '../game/friends'
import { clearPlayerData, loadPlayerData, recordFriendMatch } from '../game/storage'
import { STANDARD_RULES } from '../net/protocol'
import type { GameResult } from '../net/session'

const PLAYER_KEY = 'gops.player-data.v1'

/** The room's third match, which the guest won. */
const RESULT: GameResult = {
  game: 2, seed: 42, rules: { deckSize: 7, tieRule: 'discard', prizeOrder: 'open' }, prizes: [],
  bids: [{ host: 1, guest: 7 }, { host: 5, guest: 2 }], hostScore: 4, guestScore: 6, outcome: { winner: 'guest', by: 'resign' },
}

/** A 7-card match in the hidden order, whose prizes were drawn round by round; the host resigned in round 3. */
const HIDDEN: GameResult = { ...RESULT, rules: { ...STANDARD_RULES, deckSize: 7 }, prizes: [6, 2, 7], hostScore: 2, guestScore: 6 }

/** Newest first, as the storage keeps them. */
function played(friend: string, result: FriendMatchSummary['result'], by?: FriendMatchSummary['by']): FriendMatchSummary {
  return { id: `${Math.random()}`, playedAt: '2026-12-22T10:00:00.000Z', friend, humanScore: 20, botScore: 20, result, ...(by ? { by } : {}) }
}

describe('a friend match in the record', () => {
  it('is kept from each player’s own side', () => {
    const now = new Date('2026-12-22T10:00:00.000Z')
    const shared = { id: 'K7MW3P#2:42', playedAt: now.toISOString(), by: 'resign', seed: 42, deckSize: 7, tieRule: 'discard', prizeOrder: 'open' }
    expect(friendSummary('K7MW3P', 'host', ' Ben ', RESULT, now)).toEqual({ ...shared, friend: 'Ben', humanScore: 4, botScore: 6, result: 'bot', bids: [[1, 7], [5, 2]] })
    expect(friendSummary('K7MW3P', 'guest', 'Ana', RESULT, now)).toEqual({ ...shared, friend: 'Ana', humanScore: 6, botScore: 4, result: 'human', bids: [[7, 1], [2, 5]] })
  })

  it('names only what differs from a standard match played to the end', () => {
    const summary = friendSummary('K7MW3P', 'host', 'Ben', { ...RESULT, rules: STANDARD_RULES, outcome: { winner: 'draw', by: 'score' } })
    expect(summary.result).toBe('draw')
    for (const field of ['by', 'deckSize', 'tieRule', 'prizeOrder']) expect(field in summary).toBe(false)
  })

  it('replays an open order from its seed', () => {
    const summary = friendSummary('K7MW3P', 'guest', 'Ana', RESULT)
    expect('prizes' in summary).toBe(false)
    const state = replayFriendMatch(summary)
    expect(state?.history.map((round) => [round.humanBid, round.botBid])).toEqual([[7, 1], [2, 5]])
    const deal = startMatch(42, 7, 'discard', 'open')
    expect([...state!.revealedPrizes, ...state!.remainingPrizes]).toEqual([...deal.revealedPrizes, ...deal.remainingPrizes])
  })

  it('replays a hidden order from its prizes', () => {
    const summary = friendSummary('K7MW3P', 'guest', 'Ana', HIDDEN)
    expect(summary.prizes).toEqual([6, 2, 7])
    const state = replayFriendMatch(summary)
    expect(state).toMatchObject({ round: 3, currentPrize: 7, humanScore: 6, botScore: 2 })
    expect(state?.history.map((round) => round.prize)).toEqual([6, 2])
  })

  it('replays an entry from before the prizes were kept from its seed', () => {
    const old: FriendMatchSummary = { ...friendSummary('K7MW3P', 'guest', 'Ana', HIDDEN), prizes: undefined }
    expect(replayFriendMatch(old)?.revealedPrizes[0]).toBe(startMatch(42, 7).currentPrize)
    expect(replayFriendMatch({ ...old, seed: undefined })).toBeNull()
  })
})

describe('the friends in the player data', () => {
  beforeEach(() => localStorage.clear())
  const summary = friendSummary('K7MW3P', 'host', 'Ben', RESULT)

  it('leaves a save from before friend matches as it was', () => {
    const old = {
      schemaVersion: 1, preferredDifficulty: 'skilled', preferredDeckSize: 9, preferredTieRule: 'discard', preferredPrizeOrder: 'open', tutorialSeen: true, coachSeen: true,
      settings: { tapToPlay: false, revealSpeed: 'fast', cardLabels: 'numbers', helpers: false, soundEffects: true, playerName: 'Ana' },
      matches: [{ id: 'a', playedAt: '2026-12-14T10:00:00Z', difficulty: 'casual', modelVersion: 'v', humanScore: 50, botScore: 41, result: 'human', seed: 42, bids: [[13, 1]] }],
      daily: [], achievements: [{ id: 'first-win', earnedAt: '2026-12-14T10:00:00Z' }],
    }
    localStorage.setItem(PLAYER_KEY, JSON.stringify(old))
    expect(loadPlayerData()).toEqual({ ...old, friendMatches: [] })
    // A friend match changes nothing else in it: no new achievement, no bot match.
    expect(recordFriendMatch(summary)).toEqual({ ...old, friendMatches: [summary] })
    expect(loadPlayerData()).toEqual({ ...old, friendMatches: [summary] })
    expect(clearPlayerData().friendMatches).toEqual([])
    expect(loadPlayerData().friendMatches).toEqual([])
  })

  it('counts a match once, however often its room is opened', () => {
    recordFriendMatch(summary)
    recordFriendMatch({ ...summary, playedAt: '2026-12-23T10:00:00.000Z' })
    expect(loadPlayerData().friendMatches).toEqual([summary])
    // The rematch is another match.
    expect(recordFriendMatch(friendSummary('K7MW3P', 'host', 'Ben', { ...RESULT, game: 3, seed: 43 })).friendMatches).toHaveLength(2)
  })

  it('keeps the newest 100', () => {
    for (let seed = 0; seed < 103; seed += 1) recordFriendMatch({ ...summary, id: `R#0:${seed}`, seed })
    const { friendMatches } = loadPlayerData()
    expect(friendMatches).toHaveLength(100)
    expect(friendMatches[0].seed).toBe(102)
    expect(friendMatches[99].seed).toBe(3)
  })

  it('drops damaged entries, and only the replay of one whose bids are damaged', () => {
    const bad = [null, 7, { ...summary, friend: 'evil\u202Eeman' }, { ...summary, result: 'won' }, { ...summary, by: 'magic' }, { ...summary, deckSize: 8 }, { ...summary, humanScore: null }]
    const noBids = { ...summary, bids: [[0, 1]] as unknown as [Rank, Rank][] }
    localStorage.setItem(PLAYER_KEY, JSON.stringify({ schemaVersion: 1, matches: [], friendMatches: [...bad, noBids, summary] }))
    const rest: Partial<FriendMatchSummary> = { ...summary }
    delete (rest as { seed?: number }).seed
    delete (rest as { bids?: unknown }).bids
    expect(loadPlayerData().friendMatches).toEqual([rest, summary])

    const drawn = friendSummary('K7MW3P', 'host', 'Ben', HIDDEN)
    const badPrizes = [[], [6], [6, 6, 7], [6, 9, 7], 'x', [6, null, 7]].map((prizes) => ({ ...drawn, prizes }))
    localStorage.setItem(PLAYER_KEY, JSON.stringify({ schemaVersion: 1, matches: [], friendMatches: [drawn, ...badPrizes] }))
    const [kept, ...damaged] = loadPlayerData().friendMatches
    expect(kept).toEqual(drawn)
    expect(damaged).toHaveLength(badPrizes.length)
    for (const entry of damaged) {
      expect(entry).toMatchObject({ friend: 'Ben', humanScore: 2, botScore: 6, result: 'bot' })
      for (const field of ['seed', 'prizes', 'bids']) expect(field in entry).toBe(false)
    }
    localStorage.setItem(PLAYER_KEY, JSON.stringify({ schemaVersion: 1, matches: [], friendMatches: 'x' }))
    expect(loadPlayerData().friendMatches).toEqual([])
  })
})

describe('the record by friend', () => {
  it('is empty before the first match', () => {
    expect(friendRows([])).toEqual([])
  })

  it('counts each friend’s matches under the name they last used, the last one played first', () => {
    const rows = friendRows([played('ben', 'human'), played('Cleo', 'draw'), played('Ben', 'bot', 'resign'), played('Ben', 'human', 'claim'), played('BEN', 'bot')])
    expect(rows).toEqual([
      { name: 'ben', games: 4, wins: 2, losses: 2, draws: 0, forfeits: 0, winRate: 0.5, earlyWins: 1, earlyLosses: 1 },
      { name: 'Cleo', games: 1, wins: 0, losses: 0, draws: 1, forfeits: 0, winRate: 0, earlyWins: 0, earlyLosses: 0 },
    ])
  })

  it('reads an accent the same however it was typed, and keeps the nameless together', () => {
    expect(friendRows([played('Zoe\u0301', 'human'), played('Zo\u00e9', 'human'), played('', 'bot'), played('', 'bot')]).map((row) => [row.name.normalize('NFC'), row.games])).toEqual([['Zo\u00e9', 2], ['', 2]])
  })
})
