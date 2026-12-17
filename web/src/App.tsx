import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react'
import type { PositionAnalysis } from './bot/analysis'
import { loadManifest, modelFor, modelsFolder } from './bot/catalogue'
import { BotClient } from './bot/client'
import type { BotEngine, ModelEntry, RivalReplay } from './bot/types'
import { CardLabelContext } from './components/cardLabels'
import { ChallengeShare } from './components/ChallengeShare'
import { CoachReview } from './components/CoachReview'
import { useMatchReview } from './components/useMatchReview'
import { ConfirmDialog } from './components/ConfirmDialog'
import { DailyCard, DailyShare } from './components/DailyDeal'
import { usePrefersReducedMotion, useTicker } from './components/motion'
import { playSound, type SoundName } from './components/sound'
import { PlayingCard } from './components/PlayingCard'
import { SettingsDialog } from './components/SettingsDialog'
import { BotHand, PrizeQueue, PrizeStrip } from './components/TableInfo'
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
import { applyBidPair, createSeed, FULL_DECK, isDeckSize, rankLabel, STANDARD_ORDER, STANDARD_TIES, startMatch, totalPoints, type DeckSize, type Difficulty, type MatchState, type PrizeOrder, type Rank, type RoundResult, type TieRule } from './game/engine'
import { rankFromKey } from './game/keys'
import { encodeBotObservation, isObservationVersion, observationSize } from './game/observation'
import {
  achievementsEarnedSince,
  clearMatchInProgress,
  clearPlayerData,
  fullGames,
  isFullGame,
  loadMatchInProgress,
  loadPlayerData,
  markCoachSeen,
  markTutorialSeen,
  recordDaily,
  recordForfeit,
  recordMatch,
  saveDeckPreference,
  saveMatchInProgress,
  savePreference,
  saveSettings,
  savePrizeOrderPreference,
  saveTieRulePreference,
  type PlayerData,
  type RevealSpeed,
  type SavedMatch,
  type Settings,
} from './game/storage'
import { carriedPrizes, discardedPoints, matchOutlook, OUTLOOK_COPY, pointsInPlay, prizeStatuses, scoresBeforeLastRound } from './game/table'
import { DAILY_TIER, dailyKey, dailyLabel, dailyResultOf, dailySeed, dailyStats, siteLink } from './game/daily'
import { challengeUrl, parseChallenge, type Challenge } from './game/challenge'
import { playerPosition, rivalRounds, suggestedBids } from './game/review'
import type { SearchPosition } from './bot/search'

type Screen = 'home' | 'game' | 'results' | 'watch'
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

/** The game lengths on offer (plan 6.7): the full game and two quick ones, each with its own tiers. */
const GAME_LENGTHS: readonly { readonly deckSize: DeckSize; readonly name: string }[] = [
  { deckSize: 13, name: 'Full game' },
  { deckSize: 9, name: 'Quick' },
  { deckSize: 7, name: 'Sprint' },
]

/** The tie rules on offer (plan 6.7). Under "ties discard" each length has its own Expert. */
const TIE_CHOICES: readonly { readonly tieRule: TieRule; readonly name: string; readonly detail: string }[] = [
  { tieRule: 'carry', name: 'Ties carry', detail: 'A tied prize joins the next' },
  { tieRule: 'discard', name: 'Ties discard', detail: 'A tied prize is lost' },
]

/** Whether the prize order is face up (plan 6.7, open hand). Open-hand games have their own Experts. */
const ORDER_CHOICES: readonly { readonly prizeOrder: PrizeOrder; readonly name: string; readonly detail: string }[] = [
  { prizeOrder: 'hidden', name: 'Hidden order', detail: 'Turned up one by one' },
  { prizeOrder: 'open', name: 'Open hand', detail: 'All face up from the start' },
]

const ROUND_WORDS: Readonly<Record<DeckSize, string>> = { 13: 'thirteen', 9: 'nine', 7: 'seven' }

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

/**
 * A round resolves in two beats: both bids flip face up over the prize (``flip``), then the
 * pot goes to the winner or carries forward (``settle``). The next prize is dealt afterwards.
 */
interface Reveal {
  readonly result: RoundResult
  readonly stage: 'flip' | 'settle'
}

const FLIP_MS = 750
const SETTLE_MS = 1050
// When each sound lands, in seconds at normal speed, matched to styles.css: the bids turn face up
// at 70% of their 0.62 s flip, the pot sweep starts after 0.4 s, and the carry pulse after 0.2 s.
const FLIP_SOUND_S = 0.43
const SWEEP_SOUND_S = 0.4
const CARRY_SOUND_S = 0.2

/** Reveal timing and CSS animation durations are both scaled by the player's speed setting. */
const REVEAL_SCALE: Record<RevealSpeed, number> = { relaxed: 1.4, normal: 1, fast: 0.5 }

/** Tiers where the player may ask the coach for a hint during play (plan 6.1). */
const HINT_TIERS: ReadonlySet<Difficulty> = new Set(['beginner', 'casual'])

/** A hint for one round of one match: loading, the suggested bids, or a failure. */
interface Hint {
  readonly match: number
  readonly round: number
  readonly status: 'loading' | 'ready' | 'error'
  readonly options: readonly { readonly rank: Rank; readonly share: number }[]
}

/** Which confirmation is open on the home screen. */
type Confirm = 'forfeit' | 'replace' | 'reset' | null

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

function SettingsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <g stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><path d="M2 4h12M2 8h12M2 12h12" /></g>
      <g fill="var(--felt-deep)" stroke="currentColor" strokeWidth="1.4"><circle cx="5" cy="4" r="1.7" /><circle cx="11" cy="8" r="1.7" /><circle cx="7" cy="12" r="1.7" /></g>
    </svg>
  )
}

/** A score that ticks up to its new value while the pot is swept to the winner. */
function ScoreFigure({ value, animate, scale }: { readonly value: number; readonly animate: boolean; readonly scale: number }) {
  return <strong>{useTicker(value, animate, 550 * scale, 400 * scale)}</strong>
}

function AppMark() {
  return <span className="app-mark" aria-hidden="true"><span>G</span></span>
}

export function App() {
  const initialData = useMemo(() => loadPlayerData(), [])
  const [screen, setScreen] = useState<Screen>('home')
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
  const [selectedBid, setSelectedBid] = useState<Rank | null>(null)
  const [modelEntry, setModelEntry] = useState<ModelEntry | null>(null)
  const [loadState, setLoadState] = useState<LoadState>('idle')
  const [error, setError] = useState<string | null>(null)
  const [thinking, setThinking] = useState(false)
  const [reveal, setReveal] = useState<Reveal | null>(null)
  const reducedMotion = usePrefersReducedMotion()
  const [lastInferenceMs, setLastInferenceMs] = useState<number | null>(null)
  const [lastEngine, setLastEngine] = useState<BotEngine | null>(null)
  /** Below 920 px the ledger is a bottom sheet; this tracks whether it is open. */
  const [ledgerOpen, setLedgerOpen] = useState(false)
  const ledgerToggleRef = useRef<HTMLButtonElement | null>(null)
  const ledgerCloseRef = useRef<HTMLButtonElement | null>(null)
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
  const skipWaitRef = useRef<(() => void) | null>(null)
  /** Set when the player asks to change difficulty from the results, so the home screen opens on the picker. */
  const scrollToPickerRef = useRef(false)
  const revealing = reveal !== null
  /** What Echo had learned when the current match began; the coach replays Echo's bids from it (plan 6.14). */
  const lessonRef = useRef<PlayerBid[]>([])
  const review = useMatchReview(screen === 'results' ? match : null, { analyze: coachAnalysis, rivalReplay })
  const settings = playerData.settings
  const label = (rank: Rank) => rankLabel(rank, settings.cardLabels)
  const withLabels = (node: ReactNode) => <CardLabelContext value={settings.cardLabels}>{node}</CardLabelContext>

  /** Play a table sound if the player turned sounds on; delays follow the animations they accompany. */
  function sound(name: SoundName, delaySeconds = 0) {
    if (playerData.settings.soundEffects) playSound(name, reducedMotion ? 0 : delaySeconds)
  }

  /**
   * The coach reads positions with the Expert's search network for the deal's length, tie rule and
   * prize order, loaded next to whichever tier is playing. A position's round and hand size give the
   * deal's length; the rule and order are the match's. With `rivalMix` (the rival's chance of each of
   * its cards) the bids are also valued against what the rival actually played.
   */
  async function coachAnalysis(position: SearchPosition, rivalMix?: readonly number[]): Promise<PositionAnalysis> {
    const length = position.round + position.own.length - 1
    const deck = isDeckSize(length) ? length : FULL_DECK
    const rule = match?.tieRule ?? STANDARD_TIES
    const order = match?.prizeOrder ?? STANDARD_ORDER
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
      const analysis = await coachAnalysis(playerPosition(match))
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
    if (screen !== 'home' || !scrollToPickerRef.current) return
    scrollToPickerRef.current = false
    document.getElementById('rival')?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' })
  }, [screen, reducedMotion])

  // Every change to a live match is saved, so a refresh or a trip home never loses it.
  useEffect(() => {
    if (screen !== 'game' || !match || match.phase === 'complete') return
    saveMatchInProgress(match, difficulty, modelEntry?.modelVersion ?? 'unknown', dailyMatch ?? undefined)
  }, [screen, match, difficulty, modelEntry, dailyMatch])

  const onGameKey = useEffectEvent((event: KeyboardEvent) => {
    if (screen !== 'game' || !match || match.phase === 'complete' || showTutorial || ledgerOpen || showSettings) return
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const target = event.target instanceof HTMLElement ? event.target : null
    if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
    if (revealing) {
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault()
        skipRevealBeat()
      }
      return
    }
    if (thinking) return
    if (event.key === 'Escape') {
      setSelectedBid(null)
      return
    }
    if (event.key === 'Enter') {
      if (selectedBid === null) return
      // Enter plays the selected card unless focus is on some other control the player chose,
      // such as the rules button or a different card (which Enter then selects instead).
      const focusedCard = target?.closest<HTMLElement>('.human-hand [data-rank]')
      const onSelectedCard = focusedCard !== null && focusedCard !== undefined && Number(focusedCard.dataset.rank) === selectedBid
      if (target?.tagName === 'BUTTON' && !onSelectedCard) return
      event.preventDefault()
      void playSelectedBid()
      return
    }
    const rank = rankFromKey(event.key)
    if (rank !== null && match.remainingHumanBids.includes(rank)) {
      event.preventDefault()
      setSelectedBid(rank)
      // Focus follows the chosen card, so Enter and Tab continue from it.
      document.querySelector<HTMLElement>(`.human-hand [data-rank="${rank}"]`)?.focus({ preventScroll: true })
    }
  })

  useEffect(() => {
    const listener = (event: KeyboardEvent) => onGameKey(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  useEffect(() => {
    if (!ledgerOpen) return
    ledgerCloseRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setLedgerOpen(false)
      ledgerToggleRef.current?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [ledgerOpen])

  function closeLedger() {
    setLedgerOpen(false)
    ledgerToggleRef.current?.focus()
  }

  /** Wait for a reveal beat; the player can cut it short by tapping the table. */
  function revealBeat(milliseconds: number): Promise<void> {
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        if (skipWaitRef.current === finish) skipWaitRef.current = null
        resolve()
      }
      const timer = setTimeout(finish, milliseconds)
      skipWaitRef.current = finish
    })
  }

  function skipRevealBeat() {
    skipWaitRef.current?.()
  }

  function abandonReveal() {
    matchTokenRef.current += 1
    skipWaitRef.current?.()
    setReveal(null)
  }

  const firstRun = !playerData.coachSeen && playerData.matches.length === 0 && !resumable

  // The record, rating, achievements and Echo's lessons are calibrated on the full game; quick games get a line of their own.
  const full = useMemo(() => fullGames(playerData.matches), [playerData])
  const totals = useMemo(() => recordStats(full), [full])
  const quickTotals = useMemo(() => recordStats(playerData.matches.filter((item) => !isFullGame(item))), [playerData])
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
      setSelectedBid(null)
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

  async function playSelectedBid() {
    if (!match || selectedBid === null || thinking || revealing) return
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
      const next = applyBidPair(stateBeforeBid, selectedBid, choice.rank)
      const result = next.history[next.history.length - 1]
      if (next.phase === 'complete') {
        // Record straight away so leaving during the final reveal cannot lose the result.
        clearMatchInProgress()
        recordFinished(next)
      }
      setMatch(next)
      setSelectedBid(null)
      setThinking(false)
      const scale = REVEAL_SCALE[playerData.settings.revealSpeed]
      setReveal({ result, stage: 'flip' })
      sound('flip', FLIP_SOUND_S * scale)
      await revealBeat(FLIP_MS * scale)
      if (matchTokenRef.current !== token) return
      setReveal({ result, stage: 'settle' })
      if (result.winner === 'tie') sound('carry', CARRY_SOUND_S * scale)
      else sound(result.winner === 'human' ? 'win' : 'lose', SWEEP_SOUND_S * scale)
      await revealBeat(SETTLE_MS * scale)
      if (matchTokenRef.current !== token) return
      setReveal(null)
      if (next.phase !== 'complete') sound('deal')
      if (next.phase === 'complete') setScreen('results')
    } catch (caught) {
      if (matchTokenRef.current !== token) return
      setThinking(false)
      setReveal(null)
      setError(caught instanceof Error ? caught.message : 'The bot could not choose a bid.')
    }
  }

  /**
   * Once the result is decided, play out the remaining rounds without reveals: the player's cards go
   * lowest first and the bot bids with its normal engine. The clinch guarantees the winner is unchanged.
   */
  async function finishNow() {
    if (!match || thinking || revealing || matchOutlook(match.humanScore, match.botScore, match.deckSize) === 'open') return
    const bot = botRef.current
    const token = matchTokenRef.current
    const observationVersion = isObservationVersion(modelEntry?.observationVersion) ? modelEntry.observationVersion : 1
    let state = match
    setThinking(true)
    setError(null)
    setSelectedBid(null)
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

  function onCardClick(rank: Rank) {
    if (selectedBid === rank && settings.tapToPlay) void playSelectedBid()
    else setSelectedBid(rank)
  }

  function closeTutorial() {
    setShowTutorial(false)
    setPlayerData(markTutorialSeen())
  }

  function returnHome(toPicker = false) {
    scrollToPickerRef.current = toPicker
    abandonReveal()
    setThinking(false)
    setLedgerOpen(false)
    setScreen('home')
    setCoaching(false)
    setDailyMatch(null)
    setMatch(null)
    setSelectedBid(null)
    setError(null)
    setLoadState('idle')
    setResumable(loadMatchInProgress())
  }

  function resetStats() {
    const data = clearPlayerData()
    setPlayerData(data)
    setDifficulty(data.preferredDifficulty)
    setResumable(null)
  }

  if (screen === 'watch') {
    return withLabels(
      <WatchMode key={`${watchSeats.left}-${watchSeats.right}-${watchRun}`} left={watchSeats.left} right={watchSeats.right} onNewDeal={() => setWatchRun((count) => count + 1)} onExit={() => setScreen('home')} />,
    )
  }

  if (screen === 'game' && match) {
    const flipping = reveal?.stage === 'flip'
    const settling = reveal?.stage === 'settle'
    const result = reveal?.result ?? null
    // While bids flip, the table still shows the round being played: its prize, the scores
    // before it, and a ledger without it. Once it settles the outcome is applied.
    const shownHistory = flipping ? match.history.slice(0, -1) : match.history
    const shownScores = flipping ? scoresBeforeLastRound(match) : match
    const shownRound = result?.round ?? match.round
    const shownPrize = (result?.prize ?? match.currentPrize ?? match.history.at(-1)?.prize ?? 1) as Rank
    const shownCarry = result ? result.potValue - result.prize : match.carriedPot
    const deck = match.deckSize
    const discard = match.tieRule === 'discard'
    const open = match.prizeOrder === 'open'
    const ruleChips = [open && 'Open hand', discard && 'Ties discard'].filter((chip): chip is string => Boolean(chip))
    // Open hand: the prizes after the one on the table. While a round resolves the next prize isn't dealt yet, so it leads the queue.
    const queue = result && match.currentPrize !== null ? [match.currentPrize, ...match.remainingPrizes] : match.remainingPrizes
    const statuses = prizeStatuses(shownHistory, result ? (flipping ? result.prize : null) : match.currentPrize, match.phase === 'complete' && !flipping, deck)
    const shownDiscarded = discardedPoints(shownHistory)
    const left = pointsInPlay(shownScores.humanScore, shownScores.botScore, deck, shownDiscarded)
    const outlook = matchOutlook(shownScores.humanScore, shownScores.botScore, deck, shownDiscarded)
    const canFinish = match.phase === 'awaiting_bid' && !revealing && matchOutlook(match.humanScore, match.botScore, deck, discardedPoints(match.history)) !== 'open' && match.remainingHumanBids.length > 1
    const outcome = result?.winner ?? null
    const canHint = HINT_TIERS.has(difficulty) && match.phase === 'awaiting_bid'
    const shownHint = canHint && !revealing && hint?.match === matchNumber && hint.round === match.round ? hint : null
    const hinted = new Set(shownHint?.status === 'ready' ? shownHint.options.map((option) => option.rank) : [])
    const tip = coaching && !thinking && !revealing && match.phase === 'awaiting_bid' && match.round <= 3 && tipDismissed < match.round ? coachTip(match.round, label(shownPrize)) : null
    // The pot's earlier tied prizes; during a reveal the round being revealed isn't carried yet.
    const carryStack = carriedPrizes(result ? match.history.slice(0, -1) : match.history)
    const motionScale = REVEAL_SCALE[settings.revealSpeed]
    const tickScores = settling && !reducedMotion
    const scoreDelta = (side: 'human' | 'bot') =>
      settling && result?.winner === side ? <em key={`d-${result.round}`} className="score-delta" aria-hidden="true">+{result.awarded}</em> : null
    const bidClass = (side: 'human' | 'bot') => (settling && outcome ? (outcome === 'tie' ? 'tie' : outcome === side ? 'win' : 'lose') : '')
    // On phones the hand wraps into two balanced rows once it holds more than seven cards.
    const handCount = match.remainingHumanBids.length
    const handRow = handCount > 7 ? Math.ceil(handCount / 2) : Math.max(1, handCount)
    return withLabels(
      <main className="game-shell" data-last-inference-ms={lastInferenceMs?.toFixed(3)} data-bot-engine={lastEngine ?? undefined} data-deck-size={deck} data-tie-rule={match.tieRule ?? STANDARD_TIES} data-prize-order={match.prizeOrder ?? STANDARD_ORDER} style={{ '--motion-scale': motionScale } as React.CSSProperties}>
        <header className="game-topbar">
          <button className="brand-button" type="button" onClick={() => returnHome()} aria-label="Return to home"><AppMark /><span>GOPS</span></button>
          <div className="round-marker"><span className="round-word">Round</span><strong>{shownRound.toString().padStart(2, '0')}</strong><span>/ {deck}</span>{ruleChips.length > 0 && <span className="rule-chip" title={[open && 'Every prize is face up from the start', discard && 'A tied prize is lost: nobody scores it'].filter(Boolean).join('. ')}>{ruleChips.map((chip) => <span key={chip} className="rule-part">{chip}</span>)}</span>}</div>
          <div className="game-actions">
            <span className={`difficulty-pill ${difficulty}`} role="img" aria-label={`Rival: ${rival.name}, ${rival.tier}`}><Crest difficulty={difficulty} size={22} /><span className="pill-name">{rival.name}</span><span className="pill-tier">{rival.tier}</span></span>
            <button
              ref={ledgerToggleRef}
              className="ledger-toggle"
              type="button"
              onClick={() => (ledgerOpen ? closeLedger() : setLedgerOpen(true))}
              aria-expanded={ledgerOpen}
              aria-controls="round-ledger"
              aria-label={`Ledger, ${shownHistory.length} of ${deck} rounds played`}
            >
              <span aria-hidden="true">Ledger</span><b aria-hidden="true">{shownHistory.length}</b>
            </button>
            <button className="icon-button" type="button" onClick={() => setShowSettings(true)} aria-label="Open settings"><SettingsIcon /></button>
            <button className="icon-button" type="button" onClick={() => setShowTutorial(true)} aria-label="Open rules">?</button>
          </div>
        </header>

        <section className="score-ribbon" aria-label="Score">
          <div><span>You</span><ScoreFigure value={shownScores.humanScore} animate={tickScores} scale={motionScale} />{scoreDelta('human')}</div>
          {settings.countingAids ? (
            <p className={`table-status ${outlook}`}>{outlook === 'open' ? `${left} pts still in play` : OUTLOOK_COPY[outlook]}</p>
          ) : (
            <p className="table-status">{shownCarry > 0 ? `${shownCarry} pts carried` : discard ? 'Ties discard the prize' : 'The table is clear'}</p>
          )}
          <div className="bot-score"><ScoreFigure value={shownScores.botScore} animate={tickScores} scale={motionScale} /><span>Bot</span>{scoreDelta('bot')}</div>
        </section>

        <div className="game-layout">
          {ledgerOpen && <div className="ledger-backdrop" onClick={closeLedger} aria-hidden="true" />}
          <aside id="round-ledger" className={`history-panel ${ledgerOpen ? 'open' : ''}`} aria-label="Round history">
            <div className="panel-heading">
              <span>Ledger</span><strong>{shownHistory.length}/{deck}</strong>
              <button ref={ledgerCloseRef} className="ledger-close" type="button" onClick={closeLedger} aria-label="Close ledger">×</button>
            </div>
            {shownHistory.length === 0 ? (
              <div className="empty-history"><span>♢</span><p>Your plays will appear here.</p></div>
            ) : (
              <ol className="history-list">
                {[...shownHistory].reverse().map((round) => (
                  <li key={round.round}>
                    <span className="ledger-round">{round.round.toString().padStart(2, '0')}</span>
                    <span className="ledger-prize" title={round.potValue > round.prize ? `Pot worth ${round.potValue} with the carry` : undefined}>
                      <i aria-hidden="true">♦</i>{label(round.prize)}
                      {round.potValue > round.prize && <small>+{round.potValue - round.prize}</small>}
                    </span>
                    <b className={round.winner}>{round.winner === 'tie' ? (round.carriedAfter > 0 ? 'Carry' : 'Tie') : round.winner === 'human' ? 'Won' : 'Lost'}</b>
                    <span className="ledger-bids">You {label(round.humanBid)} · Bot {label(round.botBid)}</span>
                    <strong>{round.winner === 'tie' ? (round.carriedAfter > 0 ? `${round.carriedAfter} carried` : `${round.potValue} discarded`) : `${round.awarded} ${round.awarded === 1 ? 'pt' : 'pts'}`}</strong>
                  </li>
                ))}
              </ol>
            )}
          </aside>

          <section
            className={`table ${revealing ? 'is-revealing' : ''}`}
            aria-label="Game table"
            onClick={revealing ? skipRevealBeat : undefined}
          >
            <div className="bot-zone">
              <div className="player-label"><Crest difficulty={difficulty} size={20} className="zone-crest" /><span className="rival-name">{rival.name}</span><span className="rival-style">{rival.style}</span><span className="zone-count">{match.remainingBotBids.length} left</span></div>
              {settings.countingAids && <BotHand remaining={match.remainingBotBids} justPlayed={result?.botBid ?? null} deckSize={deck} />}
            </div>

            <div className="prize-zone">
              <div className="duel">
                <div className="prize-deck" aria-hidden="true"><span>{match.remainingPrizes.length}</span></div>
                {result && (
                  <div className={`bid-slot human ${bidClass('human')}`}>
                    <PlayingCard key={`h-${result.round}`} rank={result.humanBid} suit="spade" className="bid-flip" />
                    <span>You</span>
                  </div>
                )}
                <div className={`prize-card-wrap ${settling && outcome ? `sweep-${outcome}` : ''}`}>
                  <p className="eyebrow">{shownCarry ? `Pot worth ${shownCarry + shownPrize}` : 'Current prize'}</p>
                  <div className="prize-stack">
                    {carryStack.length > 0 && (
                      <div className="carry-stack" aria-hidden="true">
                        {carryStack.map((prize, index) => (
                          <span key={prize} className="carry-card" style={{ '--stack': Math.min(carryStack.length - index, 4) } as React.CSSProperties}>{label(prize)}</span>
                        ))}
                      </div>
                    )}
                    <PlayingCard key={`p-${shownRound}`} rank={shownPrize} suit="diamond" className="deal-in" />
                  </div>
                  {shownCarry > 0 && <span className="carry-badge">+{shownCarry} carried</span>}
                </div>
                {result && (
                  <div className={`bid-slot bot ${bidClass('bot')}`}>
                    <PlayingCard key={`b-${result.round}`} rank={result.botBid} suit="club" className="bid-flip" />
                    <span>Bot</span>
                  </div>
                )}
              </div>
              <div className="bid-reveal" aria-live="polite">
                {thinking && <span className="thinking"><i /><i /><i /> Bot is considering the table</span>}
                {flipping && result && <span>You {label(result.humanBid)} · Bot {label(result.botBid)}</span>}
                {settling && result && (
                  <span className={`round-call ${result.winner}`}>
                    {result.winner === 'tie' ? (result.carriedAfter > 0 ? `Tied at ${label(result.humanBid)} — ${result.potValue} pts carry forward` : `Tied at ${label(result.humanBid)} — ${result.potValue} ${result.potValue === 1 ? 'pt is' : 'pts are'} discarded`) : result.winner === 'human' ? `You take ${result.awarded}` : `Bot takes ${result.awarded}`}
                  </span>
                )}
                {!thinking && !revealing && <span>Choose one card. Both bids reveal together.</span>}
                {revealing && <span className="skip-hint">Tap the table to skip</span>}
              </div>
              {open && match.phase === 'awaiting_bid' && <PrizeQueue order={queue} />}
              {settings.countingAids && <PrizeStrip statuses={statuses} ties={match.tieRule} />}
            </div>

            <div className="human-zone">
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
              <div className="hand-heading">
                <div><span className="status-dot human" />YOUR HAND</div>
                <span className="hand-status">
                  {selectedBid ? `${label(selectedBid)} selected${settings.tapToPlay ? ' · tap again to play' : ''}` : 'Select a bid'}
                  {canHint && !shownHint && (
                    <button className="hint-button" type="button" disabled={thinking || revealing} onClick={() => void requestHint()}>Hint</button>
                  )}
                </span>
              </div>
              <div className="human-hand" style={{ '--hand-row': handRow } as React.CSSProperties}>
                {match.remainingHumanBids.map((rank) => (
                  <PlayingCard
                    key={rank}
                    rank={rank}
                    suit="spade"
                    selected={selectedBid === rank}
                    className={hinted.has(rank) ? 'hinted' : undefined}
                    disabled={thinking || revealing}
                    onClick={() => onCardClick(rank)}
                    compact
                  />
                ))}
              </div>
              <button className="bid-button" type="button" disabled={selectedBid === null || thinking || revealing} onClick={playSelectedBid}>
                {thinking ? 'Bid locked…' : selectedBid ? `Play ${label(selectedBid)}` : 'Choose a card'}
                <span aria-hidden="true">↗</span>
              </button>
              {canFinish && (
                <button className="finish-button" type="button" disabled={thinking} onClick={() => void finishNow()}>
                  Finish now · {match.remainingHumanBids.length} rounds left
                </button>
              )}
              <p className="key-hint" aria-hidden="true"><kbd>A</kbd>–<kbd>{rankLabel(deck as Rank)}</kbd> choose{deck >= 10 && <> · <kbd>T</kbd> ten</>} · <kbd>Enter</kbd> play · <kbd>Space</kbd> skip reveal</p>
              {error && <div className="inline-error" role="alert">{error} <button type="button" onClick={selectedBid === null && canFinish ? finishNow : playSelectedBid}>Try again</button></div>}
            </div>
          </section>
        </div>
        {showTutorial && <Tutorial onClose={closeTutorial} />}
        {showSettings && <SettingsDialog settings={settings} onChange={updateSettings} onClose={() => setShowSettings(false)} />}
      </main>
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
        <div className="length-picker" role="group" aria-labelledby="length-title">
          <span id="length-title" className="length-title">Game length</span>
          <div className="length-options">
            {GAME_LENGTHS.map((item) => (
              <button
                key={item.deckSize}
                className={`length-option ${deckSize === item.deckSize ? 'selected' : ''}`}
                type="button"
                aria-pressed={deckSize === item.deckSize}
                onClick={() => selectDeckSize(item.deckSize)}
              >
                <strong>{item.name}</strong> <span>{item.deckSize} cards<span className="length-points"> · {totalPoints(item.deckSize)} points</span></span>
              </button>
            ))}
          </div>
        </div>
        <div className="length-picker tie-picker" role="group" aria-labelledby="ties-title">
          <span id="ties-title" className="length-title">Ties</span>
          <div className="length-options">
            {TIE_CHOICES.map((item) => (
              <button
                key={item.tieRule}
                className={`length-option ${tieRule === item.tieRule ? 'selected' : ''}`}
                type="button"
                aria-pressed={tieRule === item.tieRule}
                onClick={() => selectTieRule(item.tieRule)}
              >
                <strong>{item.name}</strong> <span>{item.detail}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="length-picker tie-picker" role="group" aria-labelledby="order-title">
          <span id="order-title" className="length-title">Prizes</span>
          <div className="length-options">
            {ORDER_CHOICES.map((item) => (
              <button
                key={item.prizeOrder}
                className={`length-option ${prizeOrder === item.prizeOrder ? 'selected' : ''}`}
                type="button"
                aria-pressed={prizeOrder === item.prizeOrder}
                onClick={() => selectPrizeOrder(item.prizeOrder)}
              >
                <strong>{item.name}</strong> <span>{item.detail}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="start-row">
          <div><span className="privacy-dot" /> Runs privately in your browser</div>
          <button className="start-button" type="button" onClick={() => requestNewGame()} disabled={loadState === 'loading'}>
            <span>{loadState === 'loading' && loadTarget === 'new' ? 'Loading the table' : `Play ${difficultyLabel(difficulty)}${deckSize === FULL_DECK ? '' : ` · ${deckSize} cards`}${tieNote(tieRule, prizeOrder)}`}</span><b>{loadState === 'loading' && loadTarget === 'new' ? '···' : '→'}</b>
          </button>
        </div>
        {error && loadTarget === 'new' && <div className="model-error" role="alert"><strong>The bot couldn’t take its seat.</strong><span>{error}</span><button type="button" onClick={() => requestNewGame()}>Retry</button></div>}
      </section>

      <WatchPicker left={watchSeats.left} right={watchSeats.right} onChange={(left, right) => setWatchSeats({ left, right })} onWatch={() => { setWatchRun((count) => count + 1); setScreen('watch') }} />

      <section className="record-section" id="statistics">
        <div>
          <p className="eyebrow">Your record · This device</p>
          <h2>{totals.games + quickTotals.games === 0 ? 'The ledger is clean.' : `${totals.games + quickTotals.games} ${totals.games + quickTotals.games === 1 ? 'match' : 'matches'} at the table.`}</h2>
          <p>{totals.games + quickTotals.games === 0 ? 'Your results stay in this browser and appear here after your first game.' : 'No account, no cloud profile, and no tracking. These results belong to this browser.'}</p>
          {quickTotals.games > 0 && (
            <p className="quick-record">
              <strong>{variantLabel}:</strong> {quickTotals.wins} {quickTotals.wins === 1 ? 'win' : 'wins'}, {quickTotals.losses} {quickTotals.losses === 1 ? 'loss' : 'losses'}, {quickTotals.draws} {quickTotals.draws === 1 ? 'draw' : 'draws'}.
              {' '}The record, rating and achievements count the standard full game only: 13 cards, ties carried, prizes hidden.
            </p>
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
        {(totals.games + quickTotals.games > 0 || resumable) && <button className="reset-button" type="button" onClick={() => setConfirm('reset')} disabled={loadState === 'loading'}>Reset local data</button>}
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
