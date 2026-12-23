import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { PositionAnalysis } from './bot/analysis'
import { loadManifest, modelFor, modelsFolder } from './bot/catalogue'
import { BotClient } from './bot/client'
import type { BotEngine, ModelEntry, RivalReplay } from './bot/types'
import { AppMark } from './components/AppMark'
import { CardLabelContext } from './components/cardLabels'
import { ChallengeShare } from './components/ChallengeShare'
import { CoachReview } from './components/CoachReview'
import { useMatchReview } from './components/useMatchReview'
import { useReveal } from './components/useReveal'
import { ConfirmDialog } from './components/ConfirmDialog'
import { DailyCard, DailyShare } from './components/DailyDeal'
import { FriendInvite } from './components/FriendInvite'
import { FriendMatch } from './components/FriendMatch'
import { FriendSection } from './components/FriendSection'
import { FriendsRecord } from './components/FriendsRecord'
import { GameTable } from './components/GameTable'
import { usePrefersReducedMotion } from './components/motion'
import { RulePickers } from './components/RulePickers'
import { SettingsDialog } from './components/SettingsDialog'
import { Tutorial } from './components/Tutorial'
import { WatchMode } from './components/WatchMode'
import { WatchPicker } from './components/WatchPicker'
import { coachTip } from './game/coach'
import { Crest } from './components/Crest'
import { RecordDetail } from './components/RecordDetail'
import { MatchUnlocks } from './components/AchievementList'
import { KeyMoments, RoundRecap, ScoreChart } from './components/MatchRecap'
import { nextTier } from './game/recap'
import { LADDER_PERSONAS, personaFor } from './game/personas'
import { playerBids, studiedMatches, tendencies, type PlayerBid } from './game/habits'
import { HabitsCard } from './components/HabitsCard'
import { achievementStatus, type AchievementStatus } from './game/achievements'
import { estimateRating } from './game/rating'
import { recordStats } from './game/stats'
import { friendSummary, friendRows } from './game/friends'
import { applyBidPair, createSeed, FULL_DECK, isDeckSize, rankLabel, STANDARD_ORDER, STANDARD_TIES, startMatch, type DeckSize, type Difficulty, type MatchState, type PrizeOrder, type Rank, type TieRule } from './game/engine'
import { encodeBotObservation, isObservationVersion, observationSize } from './game/observation'
import {
  achievementsEarnedSince,
  clearMatchInProgress,
  clearPlayerData,
  fullGames,
  isFullGame,
  leaveFriendRoom,
  loadFriendMatch,
  loadMatchInProgress,
  loadPlayerData,
  markCoachSeen,
  markTutorialSeen,
  recordDaily,
  recordForfeit,
  recordFriendMatch,
  recordMatch,
  saveDeckPreference,
  saveMatchInProgress,
  savePreference,
  saveSettings,
  savePrizeOrderPreference,
  saveTieRulePreference,
  type PlayerData,
  type SavedFriendMatch,
  type SavedMatch,
  type Settings,
} from './game/storage'
import { discardedPoints, matchOutlook, OUTLOOK_COPY } from './game/table'
import { DAILY_TIER, dailyKey, dailyLabel, dailyResultOf, dailySeed, dailyStats, siteLink } from './game/daily'
import { challengeUrl, parseChallenge, type Challenge } from './game/challenge'
import { playerPosition, rivalRounds, suggestedBids } from './game/review'
import type { SearchPosition } from './bot/search'
import { parseFriendLink, takeLocalSeat, type FriendLink, type TakeSeat } from './net/localRoom'
import { parseRoomLink, relayUrl, roomUrl, takeOnlineSeat } from './net/onlineRoom'
import { cleanName, STANDARD_RULES, type MatchRules, type Seat } from './net/protocol'
import type { GameResult } from './net/session'
import type { Open } from './net/relayTransport'

type Screen = 'home' | 'game' | 'results' | 'watch' | 'invite' | 'friend'
type LoadState = 'idle' | 'loading' | 'ready' | 'error'
/**
 * Which deal to play: a challenge or a rematch. Without a seed, the match is dealt at random. A deal
 * with a seed is a full standard game unless it names a quick game's `deckSize`, a `tieRule` or a
 * `prizeOrder`; one without a seed takes the home screen's choices unless it names them.
 */
type Deal = {
  readonly seed?: number
  readonly tier?: Difficulty
  /** The date key, when this is the day's daily deal. */
  readonly daily?: string
  readonly deckSize?: DeckSize
  readonly tieRule?: TieRule
  readonly prizeOrder?: PrizeOrder
}

const ROUND_WORDS: Readonly<Record<DeckSize, string>> = { 13: 'thirteen', 9: 'nine', 7: 'seven' }

/** A match's rules, with the standard ones filled in. */
function rulesOf(state: MatchState): MatchRules {
  return { deckSize: deckOf(state), tieRule: state.tieRule ?? STANDARD_TIES, prizeOrder: state.prizeOrder ?? STANDARD_ORDER }
}

function deckOf(state: MatchState): DeckSize {
  return isDeckSize(state.deckSize) ? state.deckSize : FULL_DECK
}

/** Where a deal's tier files and manifest are served from. */
function modelsBase(deckSize: DeckSize, tieRule: TieRule = STANDARD_TIES, prizeOrder: PrizeOrder = STANDARD_ORDER): string {
  return `${import.meta.env.BASE_URL}${modelsFolder(deckSize, tieRule, prizeOrder)}`
}

/** The variants' note for headings: empty for the standard game. */
function tieNote(tieRule: TieRule | undefined, prizeOrder?: PrizeOrder): string {
  return `${prizeOrder === 'open' ? ' · open hand' : ''}${tieRule === 'discard' ? ' · ties discard' : ''}`
}

/** Tiers where the player may ask the coach for a hint during play (plan 6.1). */
const HINT_TIERS: ReadonlySet<Difficulty> = new Set(['beginner', 'casual'])

/** A hint for one round of one match: loading, the suggested bids, or a failure. */
interface Hint {
  readonly match: number
  readonly round: number
  readonly status: 'loading' | 'ready' | 'error'
  readonly options: readonly { readonly rank: Rank; readonly share: number }[]
}

/** Which confirmation is open on the home screen; `friend` also opens over an invitation. */
type Confirm = 'forfeit' | 'replace' | 'reset' | 'friend' | null

/**
 * Inference takes a few milliseconds, which makes the bot feel mechanical. It "thinks" for a
 * short, slightly random moment instead, a little longer at higher tiers.
 */
const THINKING_MS: Record<Difficulty, readonly [number, number]> = {
  beginner: [250, 450],
  casual: [300, 550],
  skilled: [400, 650],
  expert: [450, 750],
  adaptive: [450, 750],
}

const delay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds))

function thinkingPause(difficulty: Difficulty): number {
  const [low, high] = THINKING_MS[difficulty]
  return low + Math.random() * (high - low)
}

function difficultyLabel(difficulty: Difficulty): string {
  return personaFor(difficulty).tier
}

function roomLink(room: string, name: string | undefined, rules: MatchRules): FriendLink {
  return { name: name || null, rules, room }
}

export function App() {
  const initialData = useMemo(() => loadPlayerData(), [])
  /** The table shared with a friend: one opened from the home screen or an invitation, or with a second tab (`?friend=local`, plan 7.2). */
  const [friendTable, setFriendTable] = useState<{ readonly link: FriendLink; readonly takeSeat: TakeSeat } | null>(() => {
    const link = parseFriendLink(window.location.search)
    if (link) return { link, takeSeat: takeLocalSeat }
    // A reload in a room goes straight back to the same seat (plan P7.5).
    const room = parseRoomLink(window.location.search)
    const saved = loadFriendMatch()
    if (!room || saved?.room !== room || saved.left || !relayUrl()) return null
    return { link: roomLink(room, initialData.settings.playerName, { deckSize: initialData.preferredDeckSize, tieRule: initialData.preferredTieRule, prizeOrder: initialData.preferredPrizeOrder }), takeSeat: takeOnlineSeat(room, 'join') }
  })
  /** The online room to go back to, while it lives (plan P7.5). */
  const [friendSaved, setFriendSaved] = useState<SavedFriendMatch | null>(() => loadFriendMatch())
  /** The code in a `?room=CODE` link (plan P7.4), which is an invitation until the player accepts it. */
  const [invitation] = useState(() => (friendTable ? null : parseRoomLink(window.location.search)))
  const [screen, setScreen] = useState<Screen>(friendTable ? 'friend' : invitation ? 'invite' : 'home')
  /** A challenge link (`?seed=…&tier=…`) is offered on the home screen until it is played or dismissed. */
  const [challenge, setChallenge] = useState<Challenge | null>(() => parseChallenge(window.location.search))
  const [difficulty, setDifficulty] = useState<Difficulty>(challenge?.tier ?? initialData.preferredDifficulty)
  const rival = personaFor(difficulty)
  /** The game length picked on the home screen. A challenge or a rematch can deal another length without changing it. */
  const [deckSize, setDeckSize] = useState<DeckSize>(initialData.preferredDifficulty === 'adaptive' ? FULL_DECK : initialData.preferredDeckSize)
  /** The tie rule picked on the home screen (plan 6.7); a challenge or a rematch keeps its own. */
  const [tieRule, setTieRule] = useState<TieRule>(initialData.preferredDifficulty === 'adaptive' ? STANDARD_TIES : initialData.preferredTieRule)
  /** Whether the prize order is face up (plan 6.7, open hand); a challenge or a rematch keeps its own. */
  const [prizeOrder, setPrizeOrder] = useState<PrizeOrder>(initialData.preferredDifficulty === 'adaptive' ? STANDARD_ORDER : initialData.preferredPrizeOrder)
  const [playerData, setPlayerData] = useState<PlayerData>(initialData)
  const [showTutorial, setShowTutorial] = useState(false)
  /** Watch mode (plan 6.6): who sits where. `run` changes for each new deal, which restarts the watched match. */
  const [watchSeats, setWatchSeats] = useState<{ left: Difficulty; right: Difficulty }>({ left: 'expert', right: 'skilled' })
  const [watchRun, setWatchRun] = useState(0)
  const [match, setMatch] = useState<MatchState | null>(null)
  const [modelEntry, setModelEntry] = useState<ModelEntry | null>(null)
  const [loadState, setLoadState] = useState<LoadState>('idle')
  const [error, setError] = useState<string | null>(null)
  const [thinking, setThinking] = useState(false)
  const settings = playerData.settings
  const { reveal, play, skip, cancel, sound } = useReveal(settings)
  const reducedMotion = usePrefersReducedMotion()
  const [lastInferenceMs, setLastInferenceMs] = useState<number | null>(null)
  const [lastEngine, setLastEngine] = useState<BotEngine | null>(null)
  const [resumable, setResumable] = useState<SavedMatch | null>(() => loadMatchInProgress())
  const [confirm, setConfirm] = useState<Confirm>(null)
  /** The deal waiting on the replace-match confirmation. */
  const [pendingDeal, setPendingDeal] = useState<Deal | undefined>(undefined)
  const [showSettings, setShowSettings] = useState(false)
  /** The current match is the guided first one, so rounds 1-3 carry coach tips. */
  const [coaching, setCoaching] = useState(false)
  const [tipDismissed, setTipDismissed] = useState(0)
  const [hint, setHint] = useState<Hint | null>(null)
  /** The date key when the current match is a daily deal (plan 6.3). */
  const [dailyMatch, setDailyMatch] = useState<string | null>(null)
  /** The achievements a finished match earned (plan 6.10), tied to that match's final state. */
  const [matchUnlocks, setMatchUnlocks] = useState<{ match: MatchState; unlocks: AchievementStatus[] } | null>(null)
  /** Counts matches started this visit, so a hint never carries into the next match on the same deal. */
  const [matchNumber, setMatchNumber] = useState(0)
  /** Which home-screen action the current load (and any load error) belongs to. */
  const [loadTarget, setLoadTarget] = useState<'new' | 'resume'>('new')
  /** One client for the whole visit; it keeps its worker and loaded models between matches. */
  const botRef = useRef<BotClient>(new BotClient())
  /** Bumped whenever a match starts or is abandoned, so stale reveal timers do nothing. */
  const matchTokenRef = useRef(0)
  /** The section the home screen opens on: the picker after "Change difficulty", or the friend section after a room. */
  const scrollTargetRef = useRef<'rival' | 'friend' | null>(null)
  const revealing = reveal !== null
  /** What Echo had learned when the current match began; the coach replays Echo's bids from it (plan 6.14). */
  const lessonRef = useRef<PlayerBid[]>([])
  const review = useMatchReview(screen === 'results' ? match : null, {
    analyze: (position, rivalMix) => coachAnalysis(position, match ? rulesOf(match) : STANDARD_RULES, rivalMix),
    rivalReplay,
  })
  const label = (rank: Rank) => rankLabel(rank, settings.cardLabels)
  const withLabels = (node: ReactNode) => <CardLabelContext value={settings.cardLabels}>{node}</CardLabelContext>

  /**
   * The coach reads positions with the Expert's search network for the deal's length, tie rule and
   * prize order, loaded next to whichever tier is playing. With `rivalMix` (the rival's chance of each of
   * its cards) the bids are also valued against what the rival actually played.
   */
  async function coachAnalysis(position: SearchPosition, { deckSize: deck, tieRule: rule, prizeOrder: order }: MatchRules, rivalMix?: readonly number[]): Promise<PositionAnalysis> {
    const base = modelsBase(deck, rule, order)
    const manifest = await loadManifest(`${base}manifest.json`)
    const entry = manifest.models.find((item) => item.difficulty === 'expert')
    if (!entry || (entry.engine !== 'search' && entry.engine !== 'exploit')) throw new Error('The coach is not available with these models.')
    return botRef.current.analyze(`${base}${entry.file}`, entry.sha256, position, { deckSize: deck, ties: rule, prizeOrder: order }, rivalMix)
  }

  /**
   * The rival's side of a finished match (plans 6.14 and 6.15): the worker replays the rounds through
   * an engine of the rival's that has seen no match, for the mix it played in each round and, from
   * the Expert and Echo, what their model of the player held. Echo starts from what it had learned
   * when the match began.
   */
  async function rivalReplay(played: MatchState): Promise<RivalReplay> {
    if (!modelEntry || !isObservationVersion(modelEntry.observationVersion)) throw new Error('The rival\'s model is not loaded.')
    const rules = { deckSize: deckOf(played), ties: played.tieRule ?? STANDARD_TIES, prizeOrder: played.prizeOrder ?? STANDARD_ORDER }
    const adaptive = modelEntry.engine === 'adaptive'
    return botRef.current.mixes(
      `${modelsBase(rules.deckSize, rules.ties, rules.prizeOrder)}${modelEntry.file}`,
      modelEntry.sha256,
      rivalRounds(played, modelEntry.observationVersion),
      { rules, ...(adaptive ? { variant: 'adaptive' as const, lesson: lessonRef.current } : {}) },
    )
  }

  async function requestHint() {
    if (!match || match.phase !== 'awaiting_bid' || thinking || revealing) return
    const round = match.round
    const id = matchNumber
    setHint({ match: id, round, status: 'loading', options: [] })
    try {
      const analysis = await coachAnalysis(playerPosition(match), rulesOf(match))
      setHint((current) => (current?.match === id && current.round === round ? { ...current, status: 'ready', options: suggestedBids(analysis) } : current))
    } catch {
      setHint((current) => (current?.match === id && current.round === round ? { ...current, status: 'error' } : current))
    }
  }

  function updateSettings(changes: Partial<Settings>) {
    setPlayerData(saveSettings(changes))
  }

  useEffect(() => {
    const bot = botRef.current
    return () => bot.terminate()
  }, [])

  // While the player is choosing a rival, fetch that tier in the background so Play starts at once.
  useEffect(() => {
    if (screen !== 'home') return
    let cancelled = false
    const base = modelsBase(deckSize, tieRule, prizeOrder)
    void loadManifest(`${base}manifest.json`)
      .then((manifest) => {
        const model = modelFor(manifest, difficulty)
        if (!cancelled && model) return botRef.current.preload(`${base}${model.entry.file}`, model.entry.sha256, model.variant, { deckSize, ties: tieRule, prizeOrder })
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [screen, difficulty, deckSize, tieRule, prizeOrder])

  useEffect(() => {
    if (screen !== 'home' || !scrollTargetRef.current) return
    const target = document.getElementById(scrollTargetRef.current)
    scrollTargetRef.current = null
    target?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' })
  }, [screen, reducedMotion])

  // Every change to a live match is saved, so a refresh or a trip home never loses it.
  useEffect(() => {
    if (screen !== 'game' || !match || match.phase === 'complete') return
    saveMatchInProgress(match, difficulty, modelEntry?.modelVersion ?? 'unknown', dailyMatch ?? undefined)
  }, [screen, match, difficulty, modelEntry, dailyMatch])

  function abandonReveal() {
    matchTokenRef.current += 1
    cancel()
  }

  const firstRun = !playerData.coachSeen && playerData.matches.length === 0 && !resumable

  // The record, rating, achievements and Echo's lessons are calibrated on the full game; quick games get a line of their own.
  const full = useMemo(() => fullGames(playerData.matches), [playerData])
  const totals = useMemo(() => recordStats(full), [full])
  const quickTotals = useMemo(() => recordStats(playerData.matches.filter((item) => !isFullGame(item))), [playerData])
  /** Every match in the record, against bots and friends. */
  const played = playerData.matches.length + playerData.friendMatches.length
  /** What the games outside the main record are: quick games, ties-discard games, open-hand games, or a mix. */
  const variantLabel = useMemo(() => {
    const others = playerData.matches.filter((item) => !isFullGame(item))
    const kinds = [
      others.some((item) => (item.deckSize ?? FULL_DECK) !== FULL_DECK) && 'quick',
      others.some((item) => item.tieRule === 'discard') && 'ties-discard',
      others.some((item) => item.prizeOrder === 'open') && 'open-hand',
    ].filter((kind): kind is string => Boolean(kind))
    const listed = kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} and ${kinds.at(-1)}` : kinds[0] ?? 'quick'
    return `${listed.charAt(0).toUpperCase()}${listed.slice(1)} games`
  }, [playerData])
  const rating = useMemo(() => estimateRating(full), [full])
  const friends = useMemo(() => friendRows(playerData.friendMatches), [playerData])
  const today = dailyKey()
  const dailyToday = playerData.daily.find((item) => item.date === today)
  const dailyRecord = dailyStats(playerData.daily, today)
  const achievements = useMemo(() => achievementStatus({ ...playerData, matches: full, today }), [playerData, full, today])
  const habits = useMemo(() => {
    const bids = playerBids(full)
    return { bids, matches: studiedMatches(full), summary: tendencies(bids) }
  }, [full])
  const echo = personaFor('adaptive')

  function selectDifficulty(next: Difficulty) {
    setDifficulty(next)
    setPlayerData(savePreference(next))
    setError(null)
  }

  /** Echo plays full games only, so a quick length moves an Echo selection to the Expert. */
  function selectDeckSize(next: DeckSize) {
    setDeckSize(next)
    setPlayerData(saveDeckPreference(next))
    if (next !== FULL_DECK && difficulty === 'adaptive') selectDifficulty('expert')
    setError(null)
  }

  /** Echo plays the standard rule only, so "ties discard" moves an Echo selection to the Expert. */
  function selectTieRule(next: TieRule) {
    setTieRule(next)
    setPlayerData(saveTieRulePreference(next))
    if (next !== STANDARD_TIES && difficulty === 'adaptive') selectDifficulty('expert')
    setError(null)
  }

  /** Echo plays a hidden order only, so open hand moves an Echo selection to the Expert. */
  function selectPrizeOrder(next: PrizeOrder) {
    setPrizeOrder(next)
    setPlayerData(savePrizeOrderPreference(next))
    if (next !== STANDARD_ORDER && difficulty === 'adaptive') selectDifficulty('expert')
    setError(null)
  }

  function selectRules(picked: Partial<MatchRules>) {
    if (picked.deckSize) selectDeckSize(picked.deckSize)
    if (picked.tieRule) selectTieRule(picked.tieRule)
    if (picked.prizeOrder) selectPrizeOrder(picked.prizeOrder)
  }

  /**
   * Load the bot and enter the table, either with a fresh deal or a saved match.
   * `forfeiting` is a saved match the player chose to give up; it is only recorded once the new
   * match has loaded, so a failed load leaves the saved match (and the record) untouched.
   */
  async function startGame(resume?: SavedMatch, forfeiting?: SavedMatch, guided = false, replay?: Deal) {
    const tier = guided ? 'beginner' : resume?.difficulty ?? replay?.tier ?? difficulty
    const deck: DeckSize = resume
      ? deckOf(resume.state)
      : guided || replay?.daily
        ? FULL_DECK
        : replay?.deckSize ?? (replay?.seed !== undefined ? FULL_DECK : deckSize)
    const rule: TieRule = resume
      ? resume.state.tieRule ?? STANDARD_TIES
      : guided || replay?.daily
        ? STANDARD_TIES
        : replay?.tieRule ?? (replay?.seed !== undefined ? STANDARD_TIES : tieRule)
    const order: PrizeOrder = resume
      ? resume.state.prizeOrder ?? STANDARD_ORDER
      : guided || replay?.daily
        ? STANDARD_ORDER
        : replay?.prizeOrder ?? (replay?.seed !== undefined ? STANDARD_ORDER : prizeOrder)
    const base = modelsBase(deck, rule, order)
    setError(null)
    setLoadTarget(resume ? 'resume' : 'new')
    setLoadState('loading')
    abandonReveal()
    const bot = botRef.current
    try {
      const manifest = await loadManifest(`${base}manifest.json`)
      const model = modelFor(manifest, tier)
      if (!model) throw new Error(`No ${difficultyLabel(tier)} policy is listed in the ${deck === FULL_DECK ? '' : `${deck}-card `}${order === 'open' ? 'open-hand ' : ''}${rule === 'discard' ? 'ties-discard ' : ''}model catalogue.`)
      const { entry, variant } = model
      if (!isObservationVersion(entry.observationVersion) || entry.observationSize !== observationSize(entry.observationVersion)) {
        throw new Error('The selected policy uses an unsupported observation version.')
      }
      await bot.initialize(`${base}${entry.file}`, entry.sha256, variant, { deckSize: deck, ties: rule, prizeOrder: order })
      if (forfeiting) forfeitSavedMatch(forfeiting)
      // Echo starts every match from every full game saved so far, including a match just forfeited.
      lessonRef.current = variant === 'adaptive' ? playerBids(fullGames(loadPlayerData().matches)) : []
      if (variant === 'adaptive') await bot.learn(lessonRef.current)
      // The Expert and Echo read the player as a match goes: a resumed match picks that reading up again.
      if (resume) await bot.follow(rivalRounds(resume.state, entry.observationVersion))
      setModelEntry(entry)
      setDifficulty(tier)
      setCoaching(guided)
      setTipDismissed(0)
      setHint(null)
      setDailyMatch(resume?.daily ?? replay?.daily ?? null)
      setMatchNumber((count) => count + 1)
      if (guided) setPlayerData(markCoachSeen())
      // "Try next tier" makes that tier the default. A challenge (which has a seed) only sets this session's rival.
      if (replay?.tier && replay.seed === undefined) setPlayerData(savePreference(tier))
      setMatch(resume?.state ?? startMatch(replay?.seed ?? createSeed(), deck, rule, order))
      setResumable(null)
      setLastInferenceMs(null)
      setLastEngine(null)
      setLoadState('ready')
      setScreen('game')
      if (replay?.seed !== undefined && !replay.daily) dismissChallenge()
      sound('deal')
    } catch (caught) {
      setLoadState('error')
      setError(caught instanceof Error ? caught.message : 'The bot could not be loaded.')
    }
  }

  async function playBid(bid: Rank) {
    if (!match || thinking || revealing) return
    const bot = botRef.current
    const stateBeforeBid = match
    const token = matchTokenRef.current
    const observationVersion = isObservationVersion(modelEntry?.observationVersion) ? modelEntry.observationVersion : 1
    setThinking(true)
    setError(null)
    try {
      const [choice] = await Promise.all([
        bot.choose(encodeBotObservation(stateBeforeBid, observationVersion), stateBeforeBid.remainingBotBids),
        delay(thinkingPause(difficulty)),
      ])
      if (matchTokenRef.current !== token) return
      setLastInferenceMs(choice.latencyMs)
      setLastEngine(choice.engine)
      const next = applyBidPair(stateBeforeBid, bid, choice.rank)
      const result = next.history[next.history.length - 1]
      if (next.phase === 'complete') {
        // Record straight away so leaving during the final reveal cannot lose the result.
        clearMatchInProgress()
        recordFinished(next)
      }
      setMatch(next)
      setThinking(false)
      if (!(await play(result)) || matchTokenRef.current !== token) return
      if (next.phase !== 'complete') sound('deal')
      if (next.phase === 'complete') setScreen('results')
    } catch (caught) {
      if (matchTokenRef.current !== token) return
      setThinking(false)
      setError(caught instanceof Error ? caught.message : 'The bot could not choose a bid.')
    }
  }

  /**
   * Once the result is decided, play out the remaining rounds without reveals: the player's cards go
   * lowest first and the bot bids with its normal engine. The clinch guarantees the winner is unchanged.
   */
  async function finishNow() {
    if (!match || thinking || revealing || matchOutlook(match.humanScore, match.botScore, match.deckSize, discardedPoints(match.history)) === 'open') return
    const bot = botRef.current
    const token = matchTokenRef.current
    const observationVersion = isObservationVersion(modelEntry?.observationVersion) ? modelEntry.observationVersion : 1
    let state = match
    setThinking(true)
    setError(null)
    try {
      while (state.phase !== 'complete') {
        const choice = await bot.choose(encodeBotObservation(state, observationVersion), state.remainingBotBids)
        if (matchTokenRef.current !== token) return
        setLastInferenceMs(choice.latencyMs)
        setLastEngine(choice.engine)
        state = applyBidPair(state, Math.min(...state.remainingHumanBids), choice.rank)
      }
      clearMatchInProgress()
      recordFinished(state)
      setMatch(state)
      setThinking(false)
      setScreen('results')
    } catch (caught) {
      if (matchTokenRef.current !== token) return
      setMatch(state)
      setThinking(false)
      setError(caught instanceof Error ? caught.message : 'The bot could not choose a bid.')
    }
  }

  /** Start a new match, asking first if that would forfeit a saved one. */
  function requestNewGame(deal?: Deal) {
    if (resumable) {
      setPendingDeal(deal)
      setConfirm('replace')
    } else {
      void startGame(undefined, undefined, false, deal)
    }
  }

  /** Take the challenge off the screen and out of the address bar, so a reload doesn't offer it again. */
  function dismissChallenge() {
    setChallenge(null)
    window.history.replaceState(null, '', window.location.pathname)
  }

  /**
   * Save a finished match; a daily deal also goes into the daily record. The achievements the two
   * saves add are kept for the results page.
   */
  function recordFinished(finished: MatchState) {
    const before = loadPlayerData()
    let data = recordMatch(finished, difficulty, modelEntry?.modelVersion ?? 'unknown')
    const result = dailyMatch ? dailyResultOf(dailyMatch, finished) : null
    if (result) data = recordDaily(result)
    setPlayerData(data)
    setMatchUnlocks({ match: finished, unlocks: achievementsEarnedSince(before, data) })
  }

  function forfeitSavedMatch(saved: SavedMatch | null = resumable) {
    if (saved) {
      setPlayerData(recordForfeit(saved.state, saved.difficulty, saved.modelVersion))
      // An abandoned daily deal counts as played once a round has been bid, so it can't be retried for a better grid.
      const forfeited = saved.daily && saved.state.history.length > 0 ? dailyResultOf(saved.daily, saved.state, true) : null
      if (forfeited) setPlayerData(recordDaily(forfeited))
    }
    clearMatchInProgress()
    setResumable(null)
  }

  function rulesSeen() {
    setPlayerData(markTutorialSeen())
  }

  function closeTutorial() {
    setShowTutorial(false)
    rulesSeen()
  }

  /** Go to an online room (plan P7.4). A host's lobby starts with the rules picked on the home screen. */
  function openRoom(room: string, open: Open, typedName: string) {
    const saved = loadFriendMatch()
    if (saved?.status === 'playing' && saved.room !== room) {
      // One friend's match at a time: another room would leave this one's friend waiting.
      setFriendSaved(saved)
      setConfirm('friend')
      return
    }
    const name = cleanName(typedName)
    if (name !== (settings.playerName ?? '')) updateSettings({ playerName: name || undefined })
    window.history.replaceState(null, '', roomUrl(window.location.href, room))
    window.scrollTo(0, 0)
    setFriendTable({ link: roomLink(room, name, { deckSize, tieRule, prizeOrder }), takeSeat: takeOnlineSeat(room, open) })
    setScreen('friend')
  }

  function recordFriendResult(room: string, seat: Seat, friend: string, result: GameResult) {
    setPlayerData(recordFriendMatch(friendSummary(room, seat, friend, result)))
  }

  /** Leave the friend's table (or turn down the invitation) for the home screen, and take `?friend=` or `?room=` out of the address bar. */
  function leaveFriend() {
    window.history.replaceState(null, '', window.location.pathname)
    if (friendTable?.link.room) leaveFriendRoom(friendTable.link.room)
    const saved = loadFriendMatch()
    setFriendSaved(saved)
    // The way back to a match that is still going is at the top.
    scrollTargetRef.current = friendTable?.link.room && saved?.status !== 'playing' ? 'friend' : null
    setFriendTable(null)
    setScreen('home')
  }

  function returnHome(toPicker = false) {
    scrollTargetRef.current = toPicker ? 'rival' : null
    abandonReveal()
    setThinking(false)
    setScreen('home')
    setCoaching(false)
    setDailyMatch(null)
    setMatch(null)
    setError(null)
    setLoadState('idle')
    setResumable(loadMatchInProgress())
  }

  function resetStats() {
    const data = clearPlayerData()
    setPlayerData(data)
    setDifficulty(data.preferredDifficulty)
    setResumable(null)
    setFriendSaved(null)
  }

  function rejoin(saved: SavedFriendMatch) {
    setConfirm(null)
    openRoom(saved.room, 'join', settings.playerName ?? '')
  }

  const rejoinDialog = confirm === 'friend' && friendSaved && (
    <ConfirmDialog title="You’re still in a match." confirmLabel="Rejoin match" cancelLabel="Not now" onConfirm={() => rejoin(friendSaved)} onCancel={() => setConfirm(null)}>
      <p>Your match with {friendSaved.friend || 'your friend'} in room {friendSaved.room} isn’t over. Finish it or resign before you open another room.</p>
    </ConfirmDialog>
  )

  if (screen === 'watch') {
    return withLabels(
      <WatchMode key={`${watchSeats.left}-${watchSeats.right}-${watchRun}`} left={watchSeats.left} right={watchSeats.right} onNewDeal={() => setWatchRun((count) => count + 1)} onExit={() => setScreen('home')} />,
    )
  }

  if (screen === 'invite' && invitation) {
    return (
      <>
        <FriendInvite room={invitation} playerName={settings.playerName ?? ''} onJoin={(name) => openRoom(invitation, 'join', name)} onDismiss={leaveFriend} />
        {rejoinDialog}
      </>
    )
  }

  if (screen === 'friend' && friendTable) {
    return withLabels(
      <FriendMatch link={friendTable.link} takeSeat={friendTable.takeSeat} settings={settings} onSettingsChange={updateSettings} onRulesClosed={rulesSeen} onExit={leaveFriend} analyze={coachAnalysis} onFinished={friendTable.link.room ? recordFriendResult : undefined} />,
    )
  }

  if (screen === 'game' && match) {
    const canHint = HINT_TIERS.has(difficulty) && match.phase === 'awaiting_bid'
    const shownHint = canHint && !revealing && hint?.match === matchNumber && hint.round === match.round ? hint : null
    const hinted = new Set(shownHint?.status === 'ready' ? shownHint.options.map((option) => option.rank) : [])
    const tip = coaching && !thinking && !revealing && match.currentPrize !== null && match.round <= 3 && tipDismissed < match.round ? coachTip(match.round, label(match.currentPrize)) : null
    return withLabels(
      <GameTable
        key={matchNumber}
        match={match}
        rival={{ name: rival.name, seat: 'Bot', tag: rival.tier, style: rival.style, pillClass: difficulty, clinched: OUTLOOK_COPY['bot-clinched'], crest: (size, className) => <Crest difficulty={difficulty} size={size} className={className} /> }}
        reveal={reveal}
        onSkipReveal={skip}
        busy={thinking}
        status={thinking ? <span className="thinking"><i /><i /><i /> Bot is considering the table</span> : undefined}
        onBid={(rank) => void playBid(rank)}
        onFinish={() => void finishNow()}
        onLeave={() => returnHome()}
        settings={settings}
        onSettingsChange={updateSettings}
        onRulesClosed={rulesSeen}
        error={error}
        engineReadout={{ latencyMs: lastInferenceMs, engine: lastEngine }}
        hinted={hinted}
        handAction={canHint && !shownHint && (
          <button className="hint-button" type="button" disabled={thinking || revealing} onClick={() => void requestHint()}>Hint</button>
        )}
        notes={(
          <>
            {tip && (
              <aside className="coach" aria-label="Coach tip">
                <p><strong>{tip.title}</strong> {tip.body}</p>
                <div><button type="button" onClick={() => setTipDismissed(match.round)}>Got it</button><button type="button" onClick={() => setCoaching(false)}>Hide tips</button></div>
              </aside>
            )}
            {shownHint && (
              <aside className="coach coach-hint" aria-label="Coach hint">
                <p role="status">
                  {shownHint.status === 'loading' && 'The coach is reading the table…'}
                  {shownHint.status === 'error' && 'The coach couldn’t give a hint this time.'}
                  {shownHint.status === 'ready' && (
                    <>
                      <strong>Hint.</strong>{' '}
                      {shownHint.options.length === 1
                        ? `Best play bids ${label(shownHint.options[0].rank)} here.`
                        : `Best play mixes ${shownHint.options.map((option) => `${label(option.rank)} (${Math.round(option.share * 100)}%)`).join(', ')}, so the rival can’t predict it.`}
                    </>
                  )}
                </p>
                <div><button type="button" onClick={() => setHint(null)}>Hide hint</button></div>
              </aside>
            )}
          </>
        )}
      />,
    )
  }

  if (screen === 'results' && match) {
    const won = match.winner === 'human'
    const draw = match.winner === 'draw'
    const deck = deckOf(match)
    const quick = deck !== FULL_DECK
    const rule = match.tieRule ?? STANDARD_TIES
    const discard = rule === 'discard'
    const order = match.prizeOrder ?? STANDARD_ORDER
    const open = order === 'open'
    const lost = discardedPoints(match.history)
    const next = won ? nextTier(difficulty) : null
    // Echo plays full standard games only, so a quick, ties-discard or open-hand ladder ends at the Expert.
    const upNext = (quick || discard || open) && next === 'adaptive' ? null : next
    const variant = { deckSize: deck, ...(discard ? { tieRule: rule } : {}), ...(open ? { prizeOrder: order } : {}) }
    const loading = loadState === 'loading'
    const dailyDone = dailyMatch ? playerData.daily.find((item) => item.date === dailyMatch) : undefined
    return withLabels(
      <main className="results-page">
        <div className="results-card">
          <Crest difficulty={difficulty} size={64} className="results-crest" />
          <p className="eyebrow">{dailyMatch ? `Daily Deal · ${dailyLabel(dailyMatch)}` : quick ? `${deck}-card game complete` : 'Match complete'}{tieNote(rule, order)} · {difficultyLabel(difficulty)}</p>
          <h1>{draw ? 'An even table.' : won ? 'Well played.' : `${rival.name} takes it.`}</h1>
          <p className="results-rival">{rival.name} · {rival.style}</p>
          <p className="results-copy">{draw ? 'Every awarded point balanced out.' : won ? `You read the table better across ${ROUND_WORDS[deck]} rounds.` : 'Look back at the moments below, adjust your timing, and deal again.'}</p>
          <div className="final-score">
            <div><span>You</span><strong>{match.humanScore}</strong></div>
            <span>—</span>
            <div><span>Bot</span><strong>{match.botScore}</strong></div>
          </div>
          {match.carriedPot > 0 && <p className="unclaimed-note">{match.carriedPot} points remained unclaimed after the final tie.</p>}
          {lost > 0 && <p className="unclaimed-note">Ties discarded {lost} {lost === 1 ? 'point' : 'points'}.</p>}
          {matchUnlocks?.match === match && matchUnlocks.unlocks.length > 0 && <MatchUnlocks unlocks={matchUnlocks.unlocks} />}
          {dailyDone && <DailyShare result={dailyDone} rivalName={rival.name} link={siteLink(window.location.href)} />}
          <div className="results-actions">
            {upNext && (
              <button className="primary-button" type="button" onClick={() => void startGame(undefined, undefined, false, { tier: upNext, ...variant })} disabled={loading}>
                {loading ? 'Loading rival…' : `Try ${upNext === 'adaptive' ? personaFor(upNext).name : personaFor(upNext).tier}`} <span>↑</span>
              </button>
            )}
            <button className={upNext ? 'secondary-button' : 'primary-button'} type="button" onClick={() => void startGame(undefined, undefined, false, variant)} disabled={loading}>{loading ? 'Loading rival…' : 'Play again'} <span>↻</span></button>
            <button className="secondary-button" type="button" onClick={() => void startGame(undefined, undefined, false, { seed: match.seed, ...variant })} disabled={loading}>Rematch same deal</button>
            <button className="secondary-button" type="button" onClick={() => returnHome(true)}>Change difficulty</button>
          </div>
          <ChallengeShare url={challengeUrl(window.location.href, { seed: match.seed, tier: difficulty, ...(quick ? { deckSize: deck } : {}), ...(discard ? { tieRule: rule } : {}), ...(open ? { prizeOrder: order } : {}) })} rivalName={rival.name} />
          {error && <div className="model-error" role="alert"><strong>Couldn’t load the rematch.</strong><span>{error}</span></div>}
          <ScoreChart match={match} />
          <KeyMoments match={match} labels={settings.cardLabels} />
          <CoachReview review={review} rivalName={rival.name} />
          <RoundRecap match={match} labels={settings.cardLabels} reviews={review.state.status === 'done' ? review.state.reviews : undefined} />
        </div>
      </main>
    )
  }

  return withLabels(
    <main className="home-page">
      <nav className="home-nav">
        <a className="brand" href="#top" aria-label="GOPS home"><AppMark /><span>GOPS</span></a>
        <div>
          <button type="button" onClick={() => setShowTutorial(true)}>How to play</button>
          <button type="button" onClick={() => setShowSettings(true)}>Settings</button>
          {relayUrl() && <a href="#friend">Play a friend</a>}
          <a href="#statistics">Your record</a>
        </div>
      </nav>

      {challenge && (
        <section className="resume-banner challenge-banner" aria-labelledby="challenge-banner-title">
          <div className="resume-copy">
            <p className="eyebrow">Challenge · {personaFor(challenge.tier).tier}{challenge.deckSize ? ` · ${challenge.deckSize} cards` : ''}{tieNote(challenge.tieRule, challenge.prizeOrder)}</p>
            <h2 id="challenge-banner-title">{personaFor(challenge.tier).name} is waiting with a friend’s deal</h2>
            <span>Deal {challenge.seed}. Same cards, same rival.</span>
          </div>
          <div className="resume-actions">
            <button className="secondary-button" type="button" onClick={dismissChallenge}>Not now</button>
            <button className="primary-button" type="button" onClick={() => requestNewGame({ seed: challenge.seed, tier: challenge.tier, ...(challenge.deckSize ? { deckSize: challenge.deckSize } : {}), ...(challenge.tieRule ? { tieRule: challenge.tieRule } : {}), ...(challenge.prizeOrder ? { prizeOrder: challenge.prizeOrder } : {}) })} disabled={loadState === 'loading'}>
              {loadState === 'loading' && loadTarget === 'new' ? 'Loading rival…' : 'Play this deal'} <span>→</span>
            </button>
          </div>
        </section>
      )}

      {resumable && (
        <section className="resume-banner" aria-labelledby="resume-title">
          <div className="resume-copy">
            <p className="eyebrow">{resumable.state.deckSize === FULL_DECK ? 'Match' : `${resumable.state.deckSize}-card game`} in progress{tieNote(resumable.state.tieRule, resumable.state.prizeOrder)} · {difficultyLabel(resumable.difficulty)}</p>
            <h2 id="resume-title">Round {resumable.state.round} of {resumable.state.deckSize} · You {resumable.state.humanScore} — {resumable.state.botScore} Bot</h2>
            <span>Saved automatically on this device.</span>
          </div>
          <div className="resume-actions">
            <button className="secondary-button" type="button" onClick={() => setConfirm('forfeit')} disabled={loadState === 'loading'}>Forfeit</button>
            <button className="primary-button" type="button" onClick={() => void startGame(resumable)} disabled={loadState === 'loading'}>
              {loadState === 'loading' && loadTarget === 'resume' ? 'Loading rival…' : 'Resume match'} <span>→</span>
            </button>
          </div>
          {error && loadTarget === 'resume' && <div className="model-error" role="alert"><strong>Couldn’t resume.</strong><span>{error}</span></div>}
        </section>
      )}

      {relayUrl() && friendSaved && (friendSaved.status === 'playing' || (friendSaved.status === 'lobby' && !friendSaved.left)) && (
        <section className="resume-banner" aria-labelledby="rejoin-title">
          <div className="resume-copy">
            <p className="eyebrow">Friend {friendSaved.status === 'playing' ? 'match in progress' : 'room open'} · Room {friendSaved.room}</p>
            <h2 id="rejoin-title">
              {friendSaved.status === 'playing' && friendSaved.table
                ? `Round ${friendSaved.table.round} of ${friendSaved.table.deckSize} · You ${friendSaved.table.mine} — ${friendSaved.table.theirs} ${friendSaved.friend || 'Your friend'}`
                : friendSaved.friend ? `${friendSaved.friend} is in your room` : 'Your room is waiting for a friend'}
            </h2>
            <span>Your seat is saved on this device.</span>
          </div>
          <div className="resume-actions">
            <button className="primary-button" type="button" onClick={() => rejoin(friendSaved)}>{friendSaved.status === 'playing' ? 'Rejoin match' : 'Back to the room'} <span>→</span></button>
          </div>
        </section>
      )}

      <section className="hero" id="top">
        <div className="hero-copy">
          <p className="eyebrow"><span /> Game of Pure Strategy</p>
          <h1>Thirteen cards.<br /><em>Nothing</em> left to chance.</h1>
          <p className="hero-lede">Read the prize. Read the opponent. Outbid a rival that learned the game by playing itself.</p>
          {firstRun && (
            <button className="primary-button hero-guided" type="button" onClick={() => void startGame(undefined, undefined, true)} disabled={loadState === 'loading'}>
              {loadState === 'loading' && loadTarget === 'new' ? 'Loading Pip…' : 'Play a guided first match'} <span>→</span>
            </button>
          )}
          <a className={`${firstRun ? 'secondary-button' : 'primary-button'} hero-rival`} href="#rival">Choose your rival <span>↓</span></a>
          <button className="text-button" type="button" onClick={() => setShowTutorial(true)}>Learn the game <span>↗</span></button>
        </div>
        <div className="hero-table" aria-hidden="true">
          <div className="orbit orbit-one" />
          <div className="orbit orbit-two" />
          <div className="hero-card hero-card-left"><span>A</span><b>♠</b></div>
          <div className="hero-card hero-card-main"><span>9</span><b>♦</b><small>PRIZE</small></div>
          <div className="hero-card hero-card-right"><span>K</span><b>♠</b></div>
          <span className="hero-caption">Every bid changes<br />what comes next.</span>
        </div>
      </section>

      <DailyCard
        date={today}
        rivalName={personaFor(DAILY_TIER).name}
        played={dailyToday ?? null}
        inProgress={resumable?.daily === today}
        stats={dailyRecord}
        loading={loadState === 'loading'}
        onPlay={() => (resumable?.daily === today ? void startGame(resumable) : requestNewGame({ seed: dailySeed(today), tier: DAILY_TIER, daily: today }))}
        link={siteLink(window.location.href)}
      />

      <section className="difficulty-section" id="rival" aria-labelledby="difficulty-title">
        <div className="section-heading">
          <div><p className="eyebrow">Choose your rival</p><h2 id="difficulty-title">How sharp should the table be?</h2></div>
          <p>Each level plays its own style, and each one beats the level below it in head-to-head testing.</p>
        </div>
        <div className="difficulty-grid">
          {LADDER_PERSONAS.map((item) => (
            <button
              className={`difficulty-card ${difficulty === item.id ? 'selected' : ''}`}
              type="button"
              key={item.id}
              onClick={() => selectDifficulty(item.id)}
              aria-pressed={difficulty === item.id}
            >
              <span className="difficulty-number">{item.number}</span>
              <span className={`difficulty-signal ${item.id}`}><Crest difficulty={item.id} size={44} /><span className="signal-bars" aria-hidden="true"><i /><i /><i /><i /></span></span>
              <strong>{item.tier}</strong>
              <span className="difficulty-name">{item.name}</span>
              <span className="difficulty-detail">{item.detail}</span>
              <span className="difficulty-accent">{item.style}</span>
              <span className="selection-check">✓</span>
            </button>
          ))}
          <button
            className={`difficulty-card adaptive-card ${difficulty === echo.id ? 'selected' : ''}`}
            type="button"
            onClick={() => selectDifficulty(echo.id)}
            aria-pressed={difficulty === echo.id}
            disabled={deckSize !== FULL_DECK || tieRule !== STANDARD_TIES || prizeOrder !== STANDARD_ORDER}
          >
            <Crest difficulty={echo.id} size={44} />
            <span className="adaptive-copy">
              <span className="difficulty-number">{echo.number} · Off the ladder</span>
              <strong>{echo.tier} <span className="difficulty-name">{echo.name}</span></strong>
              <span className="difficulty-detail">{echo.detail}</span>
              <span className="difficulty-accent">{echo.style}</span>
            </span>
            <span className="adaptive-status">
              {deckSize !== FULL_DECK || tieRule !== STANDARD_TIES || prizeOrder !== STANDARD_ORDER ? 'Plays the standard full game only' : habits.bids.length === 0 ? 'Hasn’t seen you play yet' : `Has studied ${habits.bids.length} of your bids from ${habits.matches} ${habits.matches === 1 ? 'match' : 'matches'}`}
            </span>
            <span className="selection-check">✓</span>
          </button>
        </div>
        <RulePickers rules={{ deckSize, tieRule, prizeOrder }} onChange={selectRules} />
        <div className="start-row">
          <div><span className="privacy-dot" /> Runs privately in your browser</div>
          <button className="start-button" type="button" onClick={() => requestNewGame()} disabled={loadState === 'loading'}>
            <span>{loadState === 'loading' && loadTarget === 'new' ? 'Loading the table' : `Play ${difficultyLabel(difficulty)}${deckSize === FULL_DECK ? '' : ` · ${deckSize} cards`}${tieNote(tieRule, prizeOrder)}`}</span><b>{loadState === 'loading' && loadTarget === 'new' ? '···' : '→'}</b>
          </button>
        </div>
        {error && loadTarget === 'new' && <div className="model-error" role="alert"><strong>The bot couldn’t take its seat.</strong><span>{error}</span><button type="button" onClick={() => requestNewGame()}>Retry</button></div>}
      </section>

      {/* Without a relay there is nobody to play against, so nothing is offered; a room's link still says why. */}
      {relayUrl() && <FriendSection playerName={settings.playerName ?? ''} onOpen={openRoom} />}

      <WatchPicker left={watchSeats.left} right={watchSeats.right} onChange={(left, right) => setWatchSeats({ left, right })} onWatch={() => { setWatchRun((count) => count + 1); setScreen('watch') }} />

      <section className="record-section" id="statistics">
        <div>
          <p className="eyebrow">Your record · This device</p>
          <h2>{played === 0 ? 'The ledger is clean.' : `${played} ${played === 1 ? 'match' : 'matches'} at the table.`}</h2>
          <p>{played === 0 ? 'Your results stay in this browser and appear here after your first game.' : 'No account, no cloud profile, and no tracking. These results belong to this browser.'}</p>
          {quickTotals.games > 0 && (
            <p className="quick-record">
              <strong>{variantLabel}:</strong> {quickTotals.wins} {quickTotals.wins === 1 ? 'win' : 'wins'}, {quickTotals.losses} {quickTotals.losses === 1 ? 'loss' : 'losses'}, {quickTotals.draws} {quickTotals.draws === 1 ? 'draw' : 'draws'}.
              {' '}The record, rating and achievements count the standard full game only: 13 cards, ties carried, prizes hidden.
            </p>
          )}
          {friends.length > 0 && (
            <p className="quick-record"><strong>Friends:</strong> {playerData.friendMatches.length} {playerData.friendMatches.length === 1 ? 'match' : 'matches'}, listed by name below and not counted in the record.</p>
          )}
        </div>
        <dl className="record-grid">
          <div><dt>Wins</dt><dd>{totals.wins}</dd></div>
          <div><dt>Losses</dt><dd>{totals.losses}{totals.forfeits > 0 && <small>incl. {totals.forfeits} {totals.forfeits === 1 ? 'forfeit' : 'forfeits'}</small>}</dd></div>
          <div><dt>Draws</dt><dd>{totals.draws}</dd></div>
          <div><dt>Win rate</dt><dd>{totals.winRate === null ? '—' : `${Math.round(totals.winRate * 100)}%`}</dd></div>
        </dl>
        {totals.games > 0 && <RecordDetail stats={totals} rating={rating} achievements={achievements} />}
        {totals.games > 0 && <HabitsCard tendencies={habits.summary} matches={habits.matches} rivalName={echo.name} />}
        {friends.length > 0 && <FriendsRecord friends={friends} />}
        {(played > 0 || resumable) && <button className="reset-button" type="button" onClick={() => setConfirm('reset')} disabled={loadState === 'loading'}>Reset local data</button>}
      </section>

      <footer>
        <span>Built for quiet rivalries.</span>
        <span>13 cards · 91 points · 0 hidden advantages</span>
      </footer>
      {showTutorial && <Tutorial onClose={closeTutorial} />}
      {showSettings && <SettingsDialog settings={settings} onChange={updateSettings} onClose={() => setShowSettings(false)} />}
      {confirm === 'replace' && resumable && (
        <ConfirmDialog
          title="Start a new match?"
          confirmLabel="Forfeit and start"
          secondary={{ label: 'Resume instead', onClick: () => { setConfirm(null); void startGame(resumable) } }}
          onConfirm={() => { setConfirm(null); void startGame(undefined, resumable, false, pendingDeal) }}
          onCancel={() => setConfirm(null)}
          tone="danger"
        >
          <p>You have a {difficultyLabel(resumable.difficulty)} match in progress (round {resumable.state.round}, {resumable.state.humanScore}–{resumable.state.botScore}). Starting a new one forfeits it{resumable.state.history.length > 0 ? ', and it counts as a loss' : ''}.</p>
        </ConfirmDialog>
      )}
      {confirm === 'forfeit' && resumable && (
        <ConfirmDialog
          title="Forfeit this match?"
          confirmLabel="Forfeit"
          onConfirm={() => { setConfirm(null); forfeitSavedMatch() }}
          onCancel={() => setConfirm(null)}
          cancelLabel="Keep playing later"
          tone="danger"
        >
          <p>{resumable.state.history.length > 0 ? 'The match is recorded as a loss in your local record.' : 'No rounds have been played, so nothing is recorded.'}</p>
        </ConfirmDialog>
      )}
      {rejoinDialog}
      {confirm === 'reset' && (
        <ConfirmDialog
          title="Reset local data?"
          confirmLabel="Reset everything"
          onConfirm={() => { setConfirm(null); resetStats() }}
          onCancel={() => setConfirm(null)}
          tone="danger"
        >
          <p>This clears your match history, preferences and any match in progress on this device. It can’t be undone.</p>
        </ConfirmDialog>
      )}
    </main>
  )
}
