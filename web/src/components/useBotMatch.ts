import { useEffect, useRef, useState } from 'react'
import { loadManifest, modelFor } from '../bot/catalogue'
import type { BotClient } from '../bot/client'
import { engineRules, modelsBase } from '../bot/coachModel'
import type { BotEngine, ModelEntry } from '../bot/types'
import type { AchievementStatus } from '../game/achievements'
import { dailyResultOf } from '../game/daily'
import { dealtRules, rulesOf, type Deal } from '../game/deal'
import { applyBidPair, createSeed, startMatch, type Difficulty, type MatchState, type Rank } from '../game/engine'
import { playerBids } from '../game/habits'
import { encodeBotObservation, isObservationVersion, observationSize } from '../game/observation'
import { personaFor } from '../game/personas'
import { rivalRounds } from '../game/review'
import {
  achievementsEarnedSince,
  clearMatchInProgress,
  fullGames,
  loadMatchInProgress,
  loadPlayerData,
  markCoachSeen,
  recordDaily,
  recordForfeit,
  recordMatch,
  saveMatchInProgress,
  savePreference,
  type PlayerData,
  type SavedMatch,
  type Settings,
} from '../game/storage'
import { discardedPoints, matchOutlook } from '../game/table'
import { STANDARD_RULES, type MatchRules } from '../net/protocol'
import type { LoadTarget } from './HomeScreen'
import { useReveal } from './useReveal'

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

interface StartOptions {
  readonly resume?: SavedMatch
  /**
   * A saved match the player chose to give up. It is only recorded once the new match has loaded, so
   * a failed load leaves the saved match (and the record) untouched.
   */
  readonly resigning?: SavedMatch
  readonly guided?: boolean
  readonly deal?: Deal
}

interface BotMatchOptions {
  readonly bot: BotClient
  readonly settings: Settings
  /** The rival and rules picked on the home page; a deal or a saved match can bring its own. */
  readonly difficulty: Difficulty
  readonly rules: MatchRules
  readonly onDifficulty: (difficulty: Difficulty) => void
  readonly onData: (data: PlayerData) => void
  /** The table is ready for a match on this deal. */
  readonly onStart: (deal?: Deal) => void
  readonly onFinish: () => void
}

export type BotMatch = ReturnType<typeof useBotMatch>

/** One match at a time against a bot, from loading the rival to recording the result. */
export function useBotMatch({ bot, settings, difficulty, rules, onDifficulty, onData, onStart, onFinish }: BotMatchOptions) {
  const [match, setMatch] = useState<MatchState | null>(null)
  /** Counts the matches started this visit: a table's own state never carries into the next match. */
  const [number, setNumber] = useState(0)
  const [entry, setEntry] = useState<ModelEntry | null>(null)
  const [load, setLoad] = useState<{ readonly state: 'idle' | 'loading' | 'error'; readonly target: LoadTarget }>({ state: 'idle', target: 'new' })
  const [error, setError] = useState<string | null>(null)
  const [thinking, setThinking] = useState(false)
  const [readout, setReadout] = useState<{ readonly latencyMs: number | null; readonly engine: BotEngine | null }>({ latencyMs: null, engine: null })
  const [resumable, setResumable] = useState<SavedMatch | null>(() => loadMatchInProgress())
  /** The current match is the guided first one, so rounds 1-3 carry coach tips. */
  const [guided, setGuided] = useState(false)
  /** The date key when the current match is a daily deal (plan 6.3). */
  const [daily, setDaily] = useState<string | null>(null)
  /** The achievements the finished match earned (plan 6.10). */
  const [unlocks, setUnlocks] = useState<readonly AchievementStatus[]>([])
  /** Bumped whenever a match starts or is abandoned, so stale reveal timers do nothing. */
  const tokenRef = useRef(0)
  const { reveal, play, skip, cancel, sound } = useReveal(settings)
  const modelVersion = entry?.modelVersion ?? 'unknown'

  // Every change to a live match is saved, so a refresh or a trip home never loses it.
  useEffect(() => {
    if (match && match.phase !== 'complete') saveMatchInProgress(match, difficulty, modelVersion, daily ?? undefined)
  }, [match, difficulty, modelVersion, daily])

  function abandonReveal() {
    tokenRef.current += 1
    cancel()
  }

  /** Load the rival and enter the table, either with a fresh deal or a saved match. */
  async function start({ resume, resigning, guided: withTips = false, deal }: StartOptions) {
    const tier = withTips ? 'beginner' : resume?.difficulty ?? deal?.tier ?? difficulty
    const dealt = resume ? rulesOf(resume.state) : withTips ? STANDARD_RULES : dealtRules(deal, rules)
    const base = modelsBase(dealt)
    setError(null)
    setLoad({ state: 'loading', target: resume ? 'resume' : 'new' })
    abandonReveal()
    try {
      const manifest = await loadManifest(`${base}manifest.json`)
      const model = modelFor(manifest, tier)
      if (!model) throw new Error(`No ${tier} model is listed in ${base}manifest.json.`)
      const { entry: loaded, variant } = model
      if (!isObservationVersion(loaded.observationVersion) || loaded.observationSize !== observationSize(loaded.observationVersion)) {
        throw new Error('The selected policy uses an unsupported observation version.')
      }
      await bot.initialize(`${base}${loaded.file}`, loaded.sha256, variant, engineRules(dealt))
      if (resigning) resign(resigning)
      // Echo starts every match from every full game saved so far, including a match just resigned.
      if (variant === 'adaptive') await bot.learn(playerBids(fullGames(loadPlayerData().matches)))
      // The Expert and Echo read the player as a match goes: a resumed match picks that reading up again.
      if (resume) await bot.follow(rivalRounds(resume.state, loaded.observationVersion))
      setEntry(loaded)
      onDifficulty(tier)
      setGuided(withTips)
      setDaily(resume?.daily ?? deal?.daily ?? null)
      setNumber((count) => count + 1)
      setUnlocks([])
      if (withTips) onData(markCoachSeen())
      // "Try next tier" makes that tier the default. A challenge (which has a seed) only sets this session's rival.
      if (deal?.tier && deal.seed === undefined) onData(savePreference(tier))
      setMatch(resume?.state ?? startMatch(deal?.seed ?? createSeed(), dealt.deckSize, dealt.tieRule, dealt.prizeOrder))
      setResumable(null)
      setReadout({ latencyMs: null, engine: null })
      setLoad((current) => ({ ...current, state: 'idle' }))
      onStart(deal)
      sound('deal')
    } catch (caught) {
      setLoad((current) => ({ ...current, state: 'error' }))
      console.error('A match could not start:', caught)
    }
  }

  async function chooseBid(state: MatchState) {
    const version = isObservationVersion(entry?.observationVersion) ? entry.observationVersion : 1
    return bot.choose(encodeBotObservation(state, version), state.remainingBotBids)
  }

  function couldNotBid(caught: unknown) {
    setThinking(false)
    console.error('The rival could not bid:', caught)
    setError(`${personaFor(difficulty).name} couldn’t bid.`)
  }

  async function playBid(bid: Rank) {
    if (!match || thinking || reveal) return
    const token = tokenRef.current
    setThinking(true)
    setError(null)
    try {
      const [choice] = await Promise.all([chooseBid(match), delay(thinkingPause(difficulty))])
      if (tokenRef.current !== token) return
      setReadout(choice)
      const next = applyBidPair(match, bid, choice.rank)
      // Record straight away so leaving during the final reveal cannot lose the result.
      if (next.phase === 'complete') record(next)
      setMatch(next)
      setThinking(false)
      if (!(await play(next.history[next.history.length - 1])) || tokenRef.current !== token) return
      if (next.phase === 'complete') onFinish()
      else sound('deal')
    } catch (caught) {
      if (tokenRef.current === token) couldNotBid(caught)
    }
  }

  /**
   * Once the result is decided, play out the remaining rounds without reveals: the player's cards go
   * lowest first and the bot bids with its normal engine. The clinch guarantees the winner is unchanged.
   */
  async function finishNow() {
    if (!match || thinking || reveal || matchOutlook(match.humanScore, match.botScore, match.deckSize, discardedPoints(match.history)) === 'open') return
    const token = tokenRef.current
    let state = match
    setThinking(true)
    setError(null)
    try {
      while (state.phase !== 'complete') {
        const choice = await chooseBid(state)
        if (tokenRef.current !== token) return
        setReadout(choice)
        state = applyBidPair(state, Math.min(...state.remainingHumanBids), choice.rank)
      }
      record(state)
      setMatch(state)
      setThinking(false)
      onFinish()
    } catch (caught) {
      if (tokenRef.current !== token) return
      setMatch(state)
      couldNotBid(caught)
    }
  }

  /** Save a finished match; a daily deal also goes into the daily record. */
  function record(finished: MatchState) {
    clearMatchInProgress()
    const before = loadPlayerData()
    let data = recordMatch(finished, difficulty, modelVersion)
    const result = daily ? dailyResultOf(daily, finished) : null
    if (result) data = recordDaily(result)
    onData(data)
    setUnlocks(achievementsEarnedSince(before, data))
  }

  /** Give a saved match up. */
  function resign(saved: SavedMatch) {
    onData(recordForfeit(saved.state, saved.difficulty, saved.modelVersion))
    // An abandoned daily deal counts as played once a round has been bid, so it can't be retried for a better grid.
    const forfeited = saved.daily && saved.state.history.length > 0 ? dailyResultOf(saved.daily, saved.state, true) : null
    if (forfeited) onData(recordDaily(forfeited))
    clearMatchInProgress()
    setResumable(null)
  }

  /** Get up from the table. A match that isn't over can be resumed. */
  function leave() {
    abandonReveal()
    setThinking(false)
    setGuided(false)
    setDaily(null)
    setMatch(null)
    setError(null)
    setLoad((current) => ({ ...current, state: 'idle' }))
    setResumable(loadMatchInProgress())
  }

  return {
    match,
    number,
    guided,
    daily,
    unlocks,
    thinking,
    reveal,
    skipReveal: skip,
    error,
    readout,
    resumable,
    /** What is being loaded, or failed to load. */
    loading: load.state === 'loading' ? load.target : null,
    failed: load.state === 'error' ? load.target : null,
    start,
    playBid,
    finishNow,
    resign,
    leave,
    /** Another choice takes the message about the last one away. */
    dropLoadError: () => setLoad((current) => (current.state === 'error' ? { ...current, state: 'idle' } : current)),
    /** After everything saved was erased. */
    forget: () => setResumable(null),
  }
}
