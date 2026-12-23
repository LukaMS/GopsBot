import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { PositionAnalysis } from './bot/analysis'
import { loadManifest, modelFor, modelsFolder } from './bot/catalogue'
import { BotClient } from './bot/client'
import type { BotEngine, ModelEntry, RivalReplay } from './bot/types'
import { CardLabelContext } from './components/cardLabels'
import { useMatchReview } from './components/useMatchReview'
import { useReveal } from './components/useReveal'
import { ConfirmDialog } from './components/ConfirmDialog'
import { FriendInvite } from './components/FriendInvite'
import { FriendMatch } from './components/FriendMatch'
import { GameTable } from './components/GameTable'
import { HomeScreen, type LoadTarget } from './components/HomeScreen'
import { usePrefersReducedMotion } from './components/motion'
import { ResultsScreen } from './components/ResultsScreen'
import { SettingsDialog } from './components/SettingsDialog'
import { Tutorial } from './components/Tutorial'
import { WatchMode } from './components/WatchMode'
import { coachTip } from './game/coach'
import { dealtRules, isStandard, rulesOf, type Deal } from './game/deal'
import { Crest } from './components/Crest'
import { personaFor } from './game/personas'
import { playerBids, type PlayerBid } from './game/habits'
import { type AchievementStatus } from './game/achievements'
import { friendSummary } from './game/friends'
import { applyBidPair, createSeed, rankLabel, startMatch, type Difficulty, type MatchState, type Rank } from './game/engine'
import { encodeBotObservation, isObservationVersion, observationSize } from './game/observation'
import {
  achievementsEarnedSince,
  clearMatchInProgress,
  clearPlayerData,
  fullGames,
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
import { discardedPoints, matchOutlook } from './game/table'
import { dailyKey, dailyResultOf } from './game/daily'
import { parseChallenge, type Challenge } from './game/challenge'
import { playerPosition, rivalRounds, suggestedBids } from './game/review'
import type { SearchPosition } from './bot/search'
import { parseFriendLink, takeLocalSeat, type FriendLink, type TakeSeat } from './net/localRoom'
import { parseRoomLink, relayUrl, roomUrl, takeOnlineSeat } from './net/onlineRoom'
import { cleanName, STANDARD_RULES, type MatchRules, type Seat } from './net/protocol'
import type { GameResult } from './net/session'
import type { Open } from './net/relayTransport'

type Screen = 'home' | 'game' | 'results' | 'watch' | 'invite' | 'friend'
type LoadState = 'idle' | 'loading' | 'ready' | 'error'
/** Where the tier files and manifest for these rules are served from. */
function modelsBase({ deckSize, tieRule, prizeOrder }: MatchRules): string {
  return `${import.meta.env.BASE_URL}${modelsFolder(deckSize, tieRule, prizeOrder)}`
}

/** The rules as the bot's worker names them. */
const engineRules = ({ deckSize, tieRule, prizeOrder }: MatchRules) => ({ deckSize, ties: tieRule, prizeOrder })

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
type Confirm = 'resign' | 'replace' | 'reset' | 'friend' | null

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
  /** The rules picked on the home screen; a challenge or a rematch keeps its own. Echo plays the standard ones only. */
  const [rules, setRules] = useState<MatchRules>(initialData.preferredDifficulty === 'adaptive'
    ? STANDARD_RULES
    : { deckSize: initialData.preferredDeckSize, tieRule: initialData.preferredTieRule, prizeOrder: initialData.preferredPrizeOrder })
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
  const [loadTarget, setLoadTarget] = useState<LoadTarget>('new')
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
  async function coachAnalysis(position: SearchPosition, played: MatchRules, rivalMix?: readonly number[]): Promise<PositionAnalysis> {
    const base = modelsBase(played)
    const manifest = await loadManifest(`${base}manifest.json`)
    const entry = manifest.models.find((item) => item.difficulty === 'expert')
    if (!entry || (entry.engine !== 'search' && entry.engine !== 'exploit')) throw new Error('The coach is not available with these models.')
    return botRef.current.analyze(`${base}${entry.file}`, entry.sha256, position, engineRules(played), rivalMix)
  }

  /**
   * The rival's side of a finished match (plans 6.14 and 6.15): the worker replays the rounds through
   * an engine of the rival's that has seen no match, for the mix it played in each round and, from
   * the Expert and Echo, what their model of the player held. Echo starts from what it had learned
   * when the match began.
   */
  async function rivalReplay(played: MatchState): Promise<RivalReplay> {
    if (!modelEntry || !isObservationVersion(modelEntry.observationVersion)) throw new Error('The rival\'s model is not loaded.')
    const adaptive = modelEntry.engine === 'adaptive'
    return botRef.current.mixes(
      `${modelsBase(rulesOf(played))}${modelEntry.file}`,
      modelEntry.sha256,
      rivalRounds(played, modelEntry.observationVersion),
      { rules: engineRules(rulesOf(played)), ...(adaptive ? { variant: 'adaptive' as const, lesson: lessonRef.current } : {}) },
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
    const base = modelsBase(rules)
    void loadManifest(`${base}manifest.json`)
      .then((manifest) => {
        const model = modelFor(manifest, difficulty)
        if (!cancelled && model) return botRef.current.preload(`${base}${model.entry.file}`, model.entry.sha256, model.variant, engineRules(rules))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [screen, difficulty, rules])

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

  /** Another choice takes the message about the last one away. */
  function dropLoadError() {
    setLoadState((state) => (state === 'error' ? 'idle' : state))
  }

  function selectDifficulty(next: Difficulty) {
    setDifficulty(next)
    setPlayerData(savePreference(next))
    dropLoadError()
  }

  /** Echo plays the standard full game only, so any other rule moves an Echo selection to the Expert. */
  function selectRules(picked: Partial<MatchRules>) {
    const next = { ...rules, ...picked }
    setRules(next)
    if (picked.deckSize) setPlayerData(saveDeckPreference(picked.deckSize))
    if (picked.tieRule) setPlayerData(saveTieRulePreference(picked.tieRule))
    if (picked.prizeOrder) setPlayerData(savePrizeOrderPreference(picked.prizeOrder))
    if (!isStandard(next) && difficulty === 'adaptive') selectDifficulty('expert')
    dropLoadError()
  }

  /**
   * Load the rival and enter the table, either with a fresh deal or a saved match.
   * `resigning` is a saved match the player chose to give up; it is only recorded once the new
   * match has loaded, so a failed load leaves the saved match (and the record) untouched.
   */
  async function startGame({ resume, resigning, guided = false, deal }: { readonly resume?: SavedMatch; readonly resigning?: SavedMatch; readonly guided?: boolean; readonly deal?: Deal }) {
    const tier = guided ? 'beginner' : resume?.difficulty ?? deal?.tier ?? difficulty
    const dealt = resume ? rulesOf(resume.state) : guided ? STANDARD_RULES : dealtRules(deal, rules)
    const base = modelsBase(dealt)
    setError(null)
    setLoadTarget(resume ? 'resume' : 'new')
    setLoadState('loading')
    abandonReveal()
    const bot = botRef.current
    try {
      const manifest = await loadManifest(`${base}manifest.json`)
      const model = modelFor(manifest, tier)
      if (!model) throw new Error(`No ${tier} model is listed in ${base}manifest.json.`)
      const { entry, variant } = model
      if (!isObservationVersion(entry.observationVersion) || entry.observationSize !== observationSize(entry.observationVersion)) {
        throw new Error('The selected policy uses an unsupported observation version.')
      }
      await bot.initialize(`${base}${entry.file}`, entry.sha256, variant, engineRules(dealt))
      if (resigning) resignSavedMatch(resigning)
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
      setDailyMatch(resume?.daily ?? deal?.daily ?? null)
      setMatchNumber((count) => count + 1)
      if (guided) setPlayerData(markCoachSeen())
      // "Try next tier" makes that tier the default. A challenge (which has a seed) only sets this session's rival.
      if (deal?.tier && deal.seed === undefined) setPlayerData(savePreference(tier))
      setMatch(resume?.state ?? startMatch(deal?.seed ?? createSeed(), dealt.deckSize, dealt.tieRule, dealt.prizeOrder))
      setResumable(null)
      setLastInferenceMs(null)
      setLastEngine(null)
      setLoadState('ready')
      setScreen('game')
      if (deal?.seed !== undefined && !deal.daily) dismissChallenge()
      sound('deal')
    } catch (caught) {
      setLoadState('error')
      console.error('A match could not start:', caught)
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
      console.error('The rival could not bid:', caught)
      setError(`${rival.name} couldn’t bid.`)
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
      console.error('The rival could not bid:', caught)
      setError(`${rival.name} couldn’t bid.`)
    }
  }

  /** Start a new match, asking first if that would forfeit a saved one. */
  function requestNewGame(deal?: Deal) {
    if (resumable) {
      setPendingDeal(deal)
      setConfirm('replace')
    } else {
      void startGame({ deal })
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

  function resignSavedMatch(saved: SavedMatch | null = resumable) {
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
    setFriendTable({ link: roomLink(room, name, rules), takeSeat: takeOnlineSeat(room, open) })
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
    const tip = coaching && !thinking && !revealing && match.currentPrize !== null && match.round <= 3 && tipDismissed < match.round ? coachTip(match.round, label(match.currentPrize), rival.name) : null
    return withLabels(
      <GameTable
        key={matchNumber}
        match={match}
        rival={{ name: rival.name, tag: rival.tier, crest: (size, className) => <Crest difficulty={difficulty} size={size} className={className} /> }}
        reveal={reveal}
        onSkipReveal={skip}
        busy={thinking}
        status={thinking ? <span className="thinking"><i /><i /><i /> {rival.name} is thinking</span> : undefined}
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
                  {shownHint.status === 'loading' && 'Looking at the table…'}
                  {shownHint.status === 'error' && 'No hint this time. Try again next round.'}
                  {shownHint.status === 'ready' && (
                    <>
                      <strong>{shownHint.options.length === 1 ? 'Best bid:' : 'Best mix:'}</strong>{' '}
                      {shownHint.options.length === 1
                        ? `${label(shownHint.options[0].rank)}.`
                        : `${shownHint.options.map((option) => `${label(option.rank)} (${Math.round(option.share * 100)}%)`).join(', ')}. Mixing keeps you hard to read.`}
                    </>
                  )}
                </p>
                <div><button type="button" onClick={() => setHint(null)} aria-label="Hide hint">Hide</button></div>
              </aside>
            )}
          </>
        )}
      />,
    )
  }

  if (screen === 'results' && match) {
    return withLabels(
      <ResultsScreen
        match={match}
        difficulty={difficulty}
        daily={dailyMatch}
        dailyResult={dailyMatch ? playerData.daily.find((item) => item.date === dailyMatch) : undefined}
        unlocks={matchUnlocks?.match === match ? matchUnlocks.unlocks : []}
        review={review}
        labels={settings.cardLabels}
        loading={loadState === 'loading'}
        failed={loadState === 'error'}
        onPlay={(deal) => void startGame({ deal })}
        onHome={() => returnHome(true)}
      />,
    )
  }

  return withLabels(
    <HomeScreen
      data={playerData}
      today={dailyKey()}
      difficulty={difficulty}
      rules={rules}
      onDifficulty={selectDifficulty}
      onRules={selectRules}
      loading={loadState === 'loading' ? loadTarget : null}
      failed={loadState === 'error' ? loadTarget : null}
      resumable={resumable}
      challenge={challenge}
      friendSaved={friendSaved}
      online={Boolean(relayUrl())}
      watchSeats={watchSeats}
      onWatchSeats={(left, right) => setWatchSeats({ left, right })}
      onWatch={() => { setWatchRun((count) => count + 1); setScreen('watch') }}
      onPlay={requestNewGame}
      onGuided={() => void startGame({ guided: true })}
      onResume={() => { if (resumable) void startGame({ resume: resumable }) }}
      onResign={() => setConfirm('resign')}
      onDismissChallenge={dismissChallenge}
      onRejoin={rejoin}
      onOpenRoom={openRoom}
      onTutorial={() => setShowTutorial(true)}
      onSettings={() => setShowSettings(true)}
      onReset={() => setConfirm('reset')}
    >
      {showTutorial && <Tutorial onClose={closeTutorial} />}
      {showSettings && <SettingsDialog settings={settings} onChange={updateSettings} onClose={() => setShowSettings(false)} />}
      {confirm === 'replace' && resumable && (
        <ConfirmDialog
          title="Start a new match?"
          confirmLabel="Resign and start"
          secondary={{ label: 'Resume instead', onClick: () => { setConfirm(null); void startGame({ resume: resumable }) } }}
          onConfirm={() => { setConfirm(null); void startGame({ resigning: resumable, deal: pendingDeal }) }}
          onCancel={() => setConfirm(null)}
          tone="danger"
        >
          <p>Your match against {personaFor(resumable.difficulty).name} is in round {resumable.state.round}, at {resumable.state.humanScore}–{resumable.state.botScore}. Starting a new one resigns it{resumable.state.history.length > 0 ? ', and it counts as a loss' : ''}.</p>
        </ConfirmDialog>
      )}
      {confirm === 'resign' && resumable && (
        <ConfirmDialog
          title="Resign this match?"
          confirmLabel="Resign"
          onConfirm={() => { setConfirm(null); resignSavedMatch() }}
          onCancel={() => setConfirm(null)}
          cancelLabel="Keep the match"
          tone="danger"
        >
          <p>{resumable.state.history.length > 0 ? 'It counts as a loss in your record.' : 'No round has been played, so nothing is recorded.'}</p>
        </ConfirmDialog>
      )}
      {rejoinDialog}
      {confirm === 'reset' && (
        <ConfirmDialog
          title="Erase all data?"
          confirmLabel="Erase everything"
          onConfirm={() => { setConfirm(null); resetStats() }}
          onCancel={() => setConfirm(null)}
          tone="danger"
        >
          <p>This erases your record, your settings and any match in progress from this browser. It can’t be undone.</p>
        </ConfirmDialog>
      )}
    </HomeScreen>,
  )
}
