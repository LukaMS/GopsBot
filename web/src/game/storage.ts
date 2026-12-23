import { justUnlocked, unlockAchievements, isAchievementUnlock, type AchievementInput, type AchievementStatus, type AchievementUnlock } from './achievements'
import { dailyKey, isDailyKey, isDailyResult, withDailyResult, type DailyResult } from './daily'
import { applyBidPair, FULL_DECK, isDeckSize, isPrizeOrder, isTieRule, startMatch, STANDARD_ORDER, STANDARD_TIES, type CardLabelStyle, type DeckSize, type Difficulty, type MatchState, type MatchWinner, type PrizeOrder, type Rank, type TieRule } from './engine'
import { isFriendMatchSummary, withValidFriendReplay, type FriendMatchSummary } from './friends'
import { isSecret, isValidName } from '../net/protocol'
import type { Secrets } from '../net/session'

const STORAGE_KEY = 'gops.player-data.v1'
const MATCH_KEY = 'gops.match-in-progress.v1'
const FRIEND_KEY = 'gops.friend-match.v1'
const SCHEMA_VERSION = 1
const MAX_MATCHES = 100

export interface MatchSummary {
  readonly id: string
  readonly playedAt: string
  readonly difficulty: Difficulty
  readonly modelVersion: string
  readonly humanScore: number
  readonly botScore: number
  readonly result: MatchWinner
  /** The player abandoned the match; it counts as a loss. */
  readonly forfeit?: boolean
  /** Tied rounds in the match. Matches saved before plan 6.9 don't have the round fields. */
  readonly ties?: number
  /** The largest pot the player won in the match. */
  readonly biggestPot?: number
  /** The player won the last round's pot. */
  readonly tookFinalPot?: boolean
  /** The deal and every round's bids (player, bot), so the match can be replayed (plan 6.5). Older matches don't have them. */
  readonly seed?: number
  readonly bids?: ReadonlyArray<readonly [Rank, Rank]>
  /** Cards in the deal: 9 or 7 for a quick game (plan 6.7). Older matches don't have it and were all 13. */
  readonly deckSize?: DeckSize
  /** `discard` when ties threw the prize away (plan 6.7). Absent under the standard rule, as in every older match. */
  readonly tieRule?: TieRule
  /** `open` when the prize order was face up (plan 6.7, open hand). Absent for a hidden order, as in every older match. */
  readonly prizeOrder?: PrizeOrder
}

/**
 * A full 13-card match under the standard tie rule with the prize order hidden. Only these count
 * toward the rating, achievements, tier stats and Echo's lessons, which are all calibrated on the
 * standard game.
 */
export function isFullGame(summary: MatchSummary): boolean {
  return (summary.deckSize ?? FULL_DECK) === FULL_DECK && (summary.tieRule ?? STANDARD_TIES) === STANDARD_TIES
    && (summary.prizeOrder ?? STANDARD_ORDER) === STANDARD_ORDER
}

/** The full standard matches, newest first. */
export function fullGames(matches: readonly MatchSummary[]): MatchSummary[] {
  return matches.filter(isFullGame)
}

export type RevealSpeed = 'relaxed' | 'normal' | 'fast'

export interface Settings {
  /** Tapping the already-selected card plays it. */
  readonly tapToPlay: boolean
  /** How long each round's reveal lingers. */
  readonly revealSpeed: RevealSpeed
  /** Print cards as A, J, Q, K or as their point values 1-13. */
  readonly cardLabels: CardLabelStyle
  /**
   * Show the rival's remaining cards and the state of every prize during a bot's match. Off by default;
   * a friend's table never shows them. Older saves have `countingAids` instead, which was on by default
   * and isn't read any more, so everyone starts with the helpers off.
   */
  readonly helpers: boolean
  /** Quiet table sounds (deal, flip, win, carry). Off by default. */
  readonly soundEffects: boolean
  /** The name a friend sees (plan P7.4). Absent until the player gives one. */
  readonly playerName?: string
}

export interface PlayerData {
  readonly schemaVersion: 1
  readonly preferredDifficulty: Difficulty
  /** The game length last chosen on the home screen (plan 6.7). Older saves have none and get the full game. */
  readonly preferredDeckSize: DeckSize
  /** The tie rule last chosen on the home screen (plan 6.7). Older saves have none and get the standard rule. */
  readonly preferredTieRule: TieRule
  /** The prize order last chosen on the home screen (plan 6.7). Older saves have none and get the hidden order. */
  readonly preferredPrizeOrder: PrizeOrder
  readonly tutorialSeen: boolean
  /** The guided first match has been offered and started, so the home page stops promoting it. */
  readonly coachSeen: boolean
  readonly settings: Settings
  readonly matches: readonly MatchSummary[]
  /** Finished daily deals, newest first (plan 6.3). Older saves have none. */
  readonly daily: readonly DailyResult[]
  /** Achievements earned so far, with the date each was first earned (plan 6.9). Older saves have none. */
  readonly achievements: readonly AchievementUnlock[]
  /** Finished online matches against friends, newest first (plan P7.6). Older saves have none. */
  readonly friendMatches: readonly FriendMatchSummary[]
}

export const DEFAULT_SETTINGS: Settings = { tapToPlay: true, revealSpeed: 'normal', cardLabels: 'faces', helpers: false, soundEffects: false }

const defaults: PlayerData = {
  schemaVersion: SCHEMA_VERSION,
  preferredDifficulty: 'casual',
  preferredDeckSize: FULL_DECK,
  preferredTieRule: STANDARD_TIES,
  preferredPrizeOrder: STANDARD_ORDER,
  tutorialSeen: false,
  coachSeen: false,
  settings: DEFAULT_SETTINGS,
  matches: [],
  daily: [],
  achievements: [],
  friendMatches: [],
}

function isDifficulty(value: unknown): value is Difficulty {
  return value === 'beginner' || value === 'casual' || value === 'skilled' || value === 'expert' || value === 'adaptive'
}

function isMatchSummary(value: unknown): value is MatchSummary {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<MatchSummary>
  return (item.result === 'human' || item.result === 'bot' || item.result === 'draw') && isDifficulty(item.difficulty)
    && typeof item.humanScore === 'number' && typeof item.botScore === 'number'
    // A deck size this build doesn't know would be counted as a full game, so the entry is dropped.
    && (item.deckSize === undefined || isDeckSize(item.deckSize))
    // Likewise a tie rule this build doesn't know.
    && (item.tieRule === undefined || isTieRule(item.tieRule))
    // And a prize order.
    && (item.prizeOrder === undefined || isPrizeOrder(item.prizeOrder))
}

const isRank = (value: unknown): value is Rank => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 13

function isBidList(value: unknown): value is ReadonlyArray<readonly [Rank, Rank]> {
  return Array.isArray(value) && value.length <= 13
    && value.every((pair) => Array.isArray(pair) && pair.length === 2 && isRank(pair[0]) && isRank(pair[1]))
}

/** A summary whose replay fields are malformed keeps its result but loses the fields. */
function withValidReplay(summary: MatchSummary): MatchSummary {
  if (summary.seed === undefined && summary.bids === undefined) return summary
  if (Number.isInteger(summary.seed) && (summary.seed as number) >= 0 && (summary.seed as number) <= 0xffffffff && isBidList(summary.bids)) return summary
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { seed, bids, ...rest } = summary
  return rest
}

/** Storage can be full, blocked or disabled. Writes are best effort, so the game keeps working in memory. */
function storageWrite(write: () => void): void {
  try {
    write()
  } catch {
    // Ignore: the in-memory state is still correct for this session.
  }
}

function parseSettings(value: unknown): Settings {
  const raw = (value && typeof value === 'object' ? value : {}) as Partial<Settings>
  return {
    tapToPlay: typeof raw.tapToPlay === 'boolean' ? raw.tapToPlay : DEFAULT_SETTINGS.tapToPlay,
    revealSpeed: raw.revealSpeed === 'relaxed' || raw.revealSpeed === 'fast' || raw.revealSpeed === 'normal' ? raw.revealSpeed : DEFAULT_SETTINGS.revealSpeed,
    cardLabels: raw.cardLabels === 'numbers' || raw.cardLabels === 'faces' ? raw.cardLabels : DEFAULT_SETTINGS.cardLabels,
    helpers: typeof raw.helpers === 'boolean' ? raw.helpers : DEFAULT_SETTINGS.helpers,
    soundEffects: typeof raw.soundEffects === 'boolean' ? raw.soundEffects : DEFAULT_SETTINGS.soundEffects,
    ...(isValidName(raw.playerName) && raw.playerName.trim() !== '' ? { playerName: raw.playerName } : {}),
  }
}

export function loadPlayerData(): PlayerData {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') as Partial<PlayerData> | null
    if (!parsed || parsed.schemaVersion !== SCHEMA_VERSION) return defaults
    return {
      schemaVersion: SCHEMA_VERSION,
      preferredDifficulty: isDifficulty(parsed.preferredDifficulty) ? parsed.preferredDifficulty : 'casual',
      preferredDeckSize: isDeckSize(parsed.preferredDeckSize) ? parsed.preferredDeckSize : FULL_DECK,
      preferredTieRule: isTieRule(parsed.preferredTieRule) ? parsed.preferredTieRule : STANDARD_TIES,
      preferredPrizeOrder: isPrizeOrder(parsed.preferredPrizeOrder) ? parsed.preferredPrizeOrder : STANDARD_ORDER,
      tutorialSeen: parsed.tutorialSeen === true,
      coachSeen: parsed.coachSeen === true,
      settings: parseSettings(parsed.settings),
      // A malformed entry (another build, or edited storage) is dropped rather than crashing the record.
      matches: Array.isArray(parsed.matches) ? parsed.matches.filter(isMatchSummary).slice(0, MAX_MATCHES).map((item): MatchSummary => withValidReplay(item)) : [],
      daily: Array.isArray(parsed.daily) ? parsed.daily.filter(isDailyResult).reduce<readonly DailyResult[]>((all, item) => withDailyResult(all, item), []) : [],
      achievements: Array.isArray(parsed.achievements) ? parsed.achievements.filter(isAchievementUnlock).filter((unlock, index, all) => all.findIndex((item) => item.id === unlock.id) === index) : [],
      friendMatches: Array.isArray(parsed.friendMatches) ? parsed.friendMatches.filter(isFriendMatchSummary).slice(0, MAX_MATCHES).map(withValidFriendReplay) : [],
    }
  } catch {
    return defaults
  }
}

export function savePlayerData(data: PlayerData): void {
  storageWrite(() => localStorage.setItem(STORAGE_KEY, JSON.stringify(data)))
}

export function savePreference(difficulty: Difficulty): PlayerData {
  const data = { ...loadPlayerData(), preferredDifficulty: difficulty }
  savePlayerData(data)
  return data
}

export function saveDeckPreference(deckSize: DeckSize): PlayerData {
  const data = { ...loadPlayerData(), preferredDeckSize: deckSize }
  savePlayerData(data)
  return data
}

export function saveTieRulePreference(tieRule: TieRule): PlayerData {
  const data = { ...loadPlayerData(), preferredTieRule: tieRule }
  savePlayerData(data)
  return data
}

export function savePrizeOrderPreference(prizeOrder: PrizeOrder): PlayerData {
  const data = { ...loadPlayerData(), preferredPrizeOrder: prizeOrder }
  savePlayerData(data)
  return data
}

export function saveSettings(changes: Partial<Settings>): PlayerData {
  const current = loadPlayerData()
  const data = { ...current, settings: { ...current.settings, ...changes } }
  savePlayerData(data)
  return data
}

export function markTutorialSeen(): PlayerData {
  const data = { ...loadPlayerData(), tutorialSeen: true }
  savePlayerData(data)
  return data
}

export function markCoachSeen(): PlayerData {
  const data = { ...loadPlayerData(), coachSeen: true }
  savePlayerData(data)
  return data
}

function achievementInput(data: PlayerData, now: Date): AchievementInput {
  return { matches: fullGames(data.matches), daily: data.daily, today: dailyKey(now) }
}

/** Adds any newly earned achievements to the saved unlocks, dated `now` (plan 6.9). */
function withAchievements(data: PlayerData, now: Date): PlayerData {
  return { ...data, achievements: unlockAchievements(data.achievements, achievementInput(data, now), now.toISOString()) }
}

/** The achievements earned between two saves, such as a finished match and its daily result (plan 6.10). */
export function achievementsEarnedSince(before: PlayerData, after: PlayerData, now = new Date()): AchievementStatus[] {
  return justUnlocked({ achievements: before.achievements, input: achievementInput(before, now) }, after.achievements)
}

/** Keep a daily deal's result. The first result of a date stands. */
export function recordDaily(result: DailyResult): PlayerData {
  const current = loadPlayerData()
  const data = withAchievements({ ...current, daily: withDailyResult(current.daily, result) }, new Date())
  savePlayerData(data)
  return data
}

function appendSummary(summary: MatchSummary): PlayerData {
  const current = loadPlayerData()
  const data = withAchievements({ ...current, matches: [summary, ...current.matches].slice(0, MAX_MATCHES) }, new Date(summary.playedAt))
  savePlayerData(data)
  return data
}

function summarize(state: MatchState, difficulty: Difficulty, modelVersion: string, result: MatchWinner, forfeit: boolean): MatchSummary {
  const lastRound = state.history[state.history.length - 1]
  const wonPots = state.history.filter((round) => round.winner === 'human').map((round) => round.awarded)
  return {
    id: `${Date.now()}-${state.seed}`,
    playedAt: new Date().toISOString(),
    difficulty,
    modelVersion,
    humanScore: state.humanScore,
    botScore: state.botScore,
    result,
    ...(forfeit ? { forfeit: true } : {}),
    ties: state.history.filter((round) => round.winner === 'tie').length,
    biggestPot: wonPots.length > 0 ? Math.max(...wonPots) : 0,
    // A forfeit never reaches the last round, so it can't take the final pot.
    tookFinalPot: state.phase === 'complete' && lastRound?.winner === 'human',
    seed: state.seed,
    bids: state.history.map((round) => [round.humanBid, round.botBid] as const),
    ...(isDeckSize(state.deckSize) && state.deckSize !== FULL_DECK ? { deckSize: state.deckSize } : {}),
    ...(state.tieRule === 'discard' ? { tieRule: state.tieRule } : {}),
    ...(state.prizeOrder === 'open' ? { prizeOrder: state.prizeOrder } : {}),
  }
}

export function recordMatch(state: MatchState, difficulty: Difficulty, modelVersion: string): PlayerData {
  if (state.phase !== 'complete' || state.winner === null) throw new Error('Only complete matches can be recorded.')
  return appendSummary(summarize(state, difficulty, modelVersion, state.winner, false))
}

/** Record an abandoned match as a loss. Matches with no rounds played are discarded instead. */
export function recordForfeit(state: MatchState, difficulty: Difficulty, modelVersion: string): PlayerData {
  if (state.phase === 'complete') throw new Error('A complete match cannot be forfeited.')
  if (state.history.length === 0) return loadPlayerData()
  return appendSummary(summarize(state, difficulty, modelVersion, 'bot', true))
}

/** Keep a finished friend match (plan P7.6). One that is already in the record, from before a reload, changes nothing. */
export function recordFriendMatch(summary: FriendMatchSummary): PlayerData {
  const current = loadPlayerData()
  if (current.friendMatches.some((item) => item.id === summary.id)) return current
  const data = { ...current, friendMatches: [summary, ...current.friendMatches].slice(0, MAX_MATCHES) }
  savePlayerData(data)
  return data
}

export function clearPlayerData(): PlayerData {
  storageWrite(() => localStorage.removeItem(STORAGE_KEY))
  storageWrite(() => localStorage.removeItem(MATCH_KEY))
  storageWrite(() => localStorage.removeItem(FRIEND_KEY))
  return defaults
}

// --------------------------------------------------------------------------- match in progress

/** A match in progress, stored as its seed and bids so it is rebuilt (and validated) by the rules engine. */
interface StoredMatch {
  readonly schemaVersion: 1
  readonly savedAt: string
  readonly difficulty: Difficulty
  readonly modelVersion: string
  readonly seed: number
  readonly bids: ReadonlyArray<readonly [Rank, Rank]>
  /** The date key when this is a daily deal. */
  readonly daily?: string
  /** A quick game's deck size; absent for the full game. */
  readonly deckSize?: DeckSize
  /** `discard` under the "ties discard" rule; absent under the standard rule. */
  readonly tieRule?: TieRule
  /** `open` when the prize order is face up; absent when hidden. */
  readonly prizeOrder?: PrizeOrder
}

export interface SavedMatch {
  readonly savedAt: string
  readonly difficulty: Difficulty
  readonly modelVersion: string
  readonly state: MatchState
  /** The date key when this is a daily deal. */
  readonly daily?: string
}

export function saveMatchInProgress(state: MatchState, difficulty: Difficulty, modelVersion: string, daily?: string): void {
  if (state.phase === 'complete') {
    clearMatchInProgress()
    return
  }
  const stored: StoredMatch = {
    schemaVersion: SCHEMA_VERSION,
    savedAt: new Date().toISOString(),
    difficulty,
    modelVersion,
    seed: state.seed,
    bids: state.history.map((round) => [round.humanBid, round.botBid] as const),
    ...(daily ? { daily } : {}),
    ...(isDeckSize(state.deckSize) && state.deckSize !== FULL_DECK ? { deckSize: state.deckSize } : {}),
    ...(state.tieRule === 'discard' ? { tieRule: state.tieRule } : {}),
    ...(state.prizeOrder === 'open' ? { prizeOrder: state.prizeOrder } : {}),
  }
  try {
    localStorage.setItem(MATCH_KEY, JSON.stringify(stored))
  } catch {
    // Storage can be full or disabled; resuming is a convenience, so play continues.
  }
}

export function loadMatchInProgress(): SavedMatch | null {
  try {
    const stored = JSON.parse(localStorage.getItem(MATCH_KEY) || 'null') as StoredMatch | null
    const deckValid = (stored?.deckSize === undefined || isDeckSize(stored.deckSize)) && (stored?.tieRule === undefined || isTieRule(stored.tieRule))
      && (stored?.prizeOrder === undefined || isPrizeOrder(stored.prizeOrder))
    if (!stored || stored.schemaVersion !== SCHEMA_VERSION || !isDifficulty(stored.difficulty) || !Array.isArray(stored.bids) || !deckValid) {
      if (stored) clearMatchInProgress()
      return null
    }
    const deal = startMatch(stored.seed, stored.deckSize ?? FULL_DECK, stored.tieRule ?? STANDARD_TIES, stored.prizeOrder ?? STANDARD_ORDER)
    const state = stored.bids.reduce<MatchState>((current, [human, bot]) => applyBidPair(current, human, bot), deal)
    if (state.phase === 'complete') {
      clearMatchInProgress()
      return null
    }
    return { savedAt: stored.savedAt, difficulty: stored.difficulty, modelVersion: String(stored.modelVersion), state, ...(isDailyKey(stored.daily) ? { daily: stored.daily } : {}) }
  } catch {
    clearMatchInProgress()
    return null
  }
}

export function clearMatchInProgress(): void {
  storageWrite(() => localStorage.removeItem(MATCH_KEY))
}

// --------------------------------------------------------------------------- friend match

/** The relay deletes a room nobody has used for this long (`IDLE_MS` in relay/src/room.ts). */
const ROOM_LIFE_MS = 24 * 60 * 60_000

/** The last online room this browser took a seat in, with what it takes to go on there after a reload (plan P7.5). */
export interface SavedFriendMatch {
  readonly savedAt: string
  readonly room: string
  /** The seat's secret: whoever has it has the seat. */
  readonly token: string
  readonly secrets: Secrets
  readonly status: 'lobby' | 'playing' | 'finished'
  /** The friend's name; empty while nobody has joined, or if they gave none. */
  readonly friend: string
  readonly table?: { readonly round: number; readonly deckSize: number; readonly mine: number; readonly theirs: number }
  /** The player left the lobby on purpose, so it isn't offered on the home screen. The code still gives the seat back. */
  readonly left?: boolean
}

function isCount(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0
}

/** A damaged secret is dropped, as if it had never been saved. */
function readSecrets(value: Partial<Secrets> | undefined): Secrets {
  const { seed, bid } = value ?? {}
  return {
    seed: seed && isCount(seed.game) && isSecret(seed.half) ? { game: seed.game, half: seed.half } : null,
    bid: bid && isCount(bid.game) && isCount(bid.round) && isCount(bid.bid) && isSecret(bid.nonce) ? { game: bid.game, round: bid.round, bid: bid.bid, nonce: bid.nonce } : null,
  }
}

export function saveFriendMatch(saved: Omit<SavedFriendMatch, 'savedAt'>): void {
  storageWrite(() => localStorage.setItem(FRIEND_KEY, JSON.stringify({ schemaVersion: SCHEMA_VERSION, savedAt: new Date().toISOString(), ...saved })))
}

export function loadFriendMatch(now = Date.now()): SavedFriendMatch | null {
  try {
    const stored = JSON.parse(localStorage.getItem(FRIEND_KEY) || 'null') as (Partial<SavedFriendMatch> & { readonly schemaVersion?: number }) | null
    if (!stored) return null
    const { savedAt, room, token, status, friend, table } = stored
    const age = now - Date.parse(String(savedAt))
    if (stored.schemaVersion !== SCHEMA_VERSION || !savedAt || !(age < ROOM_LIFE_MS) || typeof room !== 'string' || !isSecret(token)
      || (status !== 'lobby' && status !== 'playing' && status !== 'finished')) {
      clearFriendMatch()
      return null
    }
    const tableValid = table && [table.round, table.deckSize, table.mine, table.theirs].every(isCount)
    return {
      savedAt, room, token, status,
      secrets: readSecrets(stored.secrets),
      friend: isValidName(friend) ? friend : '',
      ...(tableValid ? { table } : {}),
      ...(stored.left === true ? { left: true } : {}),
    }
  } catch {
    clearFriendMatch()
    return null
  }
}

/** The player left this room on purpose. A match that is still going can be rejoined all the same. */
export function leaveFriendRoom(room: string): void {
  const saved = loadFriendMatch()
  if (saved?.room === room && saved.status === 'lobby') saveFriendMatch({ ...saved, left: true })
}

/** Forgets the saved room, or only if it is `room`. */
export function clearFriendMatch(room?: string): void {
  if (room !== undefined && loadFriendMatch()?.room !== room) return
  storageWrite(() => localStorage.removeItem(FRIEND_KEY))
}
