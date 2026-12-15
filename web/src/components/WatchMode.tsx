import { useContext, useEffect, useRef, useState } from 'react'
import { loadManifest } from '../bot/catalogue'
import { BotClient } from '../bot/client'
import { applyBidPair, createSeed, startMatch, type Difficulty, type MatchState } from '../game/engine'
import { encodeBotObservation, isObservationVersion, observationSize, type ObservationVersion } from '../game/observation'
import { personaFor } from '../game/personas'
import { carriedPrizes, matchOutlook, pointsInPlay, prizeStatuses } from '../game/table'
import { commentRound, introduceRound, seatNames, swapSides, type Seat } from '../game/watch'
import { CardLabelContext, useRankLabel } from './cardLabels'
import { Crest } from './Crest'
import { ScoreChart } from './MatchRecap'
import { PlayingCard } from './PlayingCard'
import { PrizeStrip } from './TableInfo'

export type WatchSpeed = 'slow' | 'normal' | 'fast'

/** How long a finished round stays on screen before the next one plays by itself. */
const ROUND_PAUSE_MS: Record<WatchSpeed, number> = { slow: 7000, normal: 4200, fast: 1500 }
const SPEED_LABELS: Record<WatchSpeed, string> = { slow: 'Slow', normal: 'Normal', fast: 'Fast' }

interface Commentary {
  readonly round: number
  readonly lines: readonly string[]
}

interface Seats {
  readonly left: { readonly client: BotClient; readonly version: ObservationVersion }
  readonly right: { readonly client: BotClient; readonly version: ObservationVersion }
}

type Status = 'loading' | 'ready' | 'error'

interface WatchModeProps {
  readonly left: Difficulty
  readonly right: Difficulty
  /** Start another deal with the same two players. */
  readonly onNewDeal: () => void
  /** Back to the home screen's picker. */
  readonly onExit: () => void
}

/**
 * Two bots play a whole match while commentary explains each round. Each seat has its own
 * worker, so two Experts (which follow one match at a time) never share state. The match plays
 * on by itself, a round at a time, until paused; "Next round" steps it by hand.
 */
export function WatchMode({ left, right, onNewDeal, onExit }: WatchModeProps) {
  const label = useRankLabel()
  const labelStyle = useContext(CardLabelContext)
  const names = seatNames(left, right)
  const [status, setStatus] = useState<Status>('loading')
  const [error, setError] = useState<string | null>(null)
  const [match, setMatch] = useState<MatchState>(() => startMatch(createSeed()))
  const [comments, setComments] = useState<readonly Commentary[]>([])
  const [playing, setPlaying] = useState(true)
  const [speed, setSpeed] = useState<WatchSpeed>('normal')
  const [stepping, setStepping] = useState(false)
  const seatsRef = useRef<Seats | null>(null)
  /** Changes when the screen is left, so a round still being chosen is dropped. */
  const aliveRef = useRef(0)
  const steppingRef = useRef(false)

  useEffect(() => {
    const token = (aliveRef.current += 1)
    const clients = [new BotClient(), new BotClient()]
    async function load() {
      try {
        const manifest = await loadManifest(`${import.meta.env.BASE_URL}models/manifest.json`)
        const prepare = async (tier: Difficulty, client: BotClient) => {
          const entry = manifest.models.find((item) => item.difficulty === tier)
          if (!entry) throw new Error(`No ${personaFor(tier).tier} policy is listed in the model catalogue.`)
          if (!isObservationVersion(entry.observationVersion) || entry.observationSize !== observationSize(entry.observationVersion)) {
            throw new Error('A selected policy uses an unsupported observation version.')
          }
          await client.initialize(`${import.meta.env.BASE_URL}models/${entry.file}`, entry.sha256)
          return { client, version: entry.observationVersion }
        }
        const [leftSeat, rightSeat] = await Promise.all([prepare(left, clients[0]), prepare(right, clients[1])])
        if (aliveRef.current !== token) return
        seatsRef.current = { left: leftSeat, right: rightSeat }
        setStatus('ready')
      } catch (caught) {
        if (aliveRef.current !== token) return
        setError(caught instanceof Error ? caught.message : 'The players could not be loaded.')
        setStatus('error')
      }
    }
    void load()
    return () => {
      aliveRef.current += 1
      for (const client of clients) client.terminate()
    }
  }, [left, right])

  const finished = match.phase === 'complete'

  async function playRound() {
    const seats = seatsRef.current
    if (!seats || steppingRef.current || match.phase !== 'awaiting_bid') return
    const token = aliveRef.current
    const before = match
    steppingRef.current = true
    setStepping(true)
    setError(null)
    try {
      // The left player sees the table from its own side: the sides are swapped for its observation.
      const [leftChoice, rightChoice] = await Promise.all([
        seats.left.client.choose(encodeBotObservation(swapSides(before), seats.left.version), before.remainingHumanBids),
        seats.right.client.choose(encodeBotObservation(before, seats.right.version), before.remainingBotBids),
      ])
      if (aliveRef.current !== token) return
      const next = applyBidPair(before, leftChoice.rank, rightChoice.rank)
      const result = next.history[next.history.length - 1]
      setMatch(next)
      setComments((existing) => [...existing, { round: result.round, lines: commentRound(before, result, names, labelStyle) }])
    } catch (caught) {
      if (aliveRef.current !== token) return
      setPlaying(false)
      setError(caught instanceof Error ? caught.message : 'A player could not choose a bid.')
    } finally {
      steppingRef.current = false
      if (aliveRef.current === token) setStepping(false)
    }
  }

  // While playing, the next round starts after a pause long enough to read the commentary.
  useEffect(() => {
    if (!playing || status !== 'ready' || finished || stepping) return
    const timer = setTimeout(() => void playRound(), comments.length === 0 ? 900 : ROUND_PAUSE_MS[speed])
    return () => clearTimeout(timer)
    // playRound reads the current match; the effect restarts whenever it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, status, finished, stepping, speed, match])

  const last = match.history.at(-1) ?? null
  const latest = comments.at(-1) ?? null
  const clinchedBy: Seat | null = (() => {
    const outlook = matchOutlook(match.humanScore, match.botScore)
    return outlook === 'human-clinched' ? 'left' : outlook === 'bot-clinched' ? 'right' : null
  })()
  const statuses = prizeStatuses(match.history, match.currentPrize, finished)
  const carryStack = carriedPrizes(match.history)
  const winnerName = match.winner === 'human' ? names.left : match.winner === 'bot' ? names.right : null
  const upNext = match.phase === 'awaiting_bid' ? match.currentPrize : null
  const outcomeClass = (seat: Seat) => (!last || last.winner === 'tie' ? (last ? 'tie' : '') : (last.winner === 'human') === (seat === 'left') ? 'win' : 'lose')

  return (
    <main className="game-shell watch-shell" data-watch-status={status} data-watch-round={match.history.length}>
      <header className="game-topbar">
        <button className="brand-button" type="button" onClick={onExit} aria-label="Return to home"><span className="app-mark" aria-hidden="true"><span>G</span></span><span>GOPS</span></button>
        <div className="round-marker"><span className="round-word">Played</span><strong>{match.history.length.toString().padStart(2, '0')}</strong><span>/ 13</span></div>
        <div className="game-actions">
          <span className="watch-tag">Bots only</span>
        </div>
      </header>

      <section className="watch-players" aria-label="Players">
        {(['left', 'right'] as const).map((seat) => {
          const tier = seat === 'left' ? left : right
          const score = seat === 'left' ? match.humanScore : match.botScore
          const hand = seat === 'left' ? match.remainingHumanBids : match.remainingBotBids
          return (
            <div key={seat} className={`watch-player ${seat} ${clinchedBy === seat ? 'clinched' : ''}`}>
              <Crest difficulty={tier} size={34} />
              <div>
                <strong>{names[seat]}</strong>
                <span>{personaFor(tier).tier} · {hand.length} cards left</span>
              </div>
              <b className="watch-score" aria-label={`${names[seat]} has ${score} points`}>{score}</b>
            </div>
          )
        })}
      </section>

      <section className="watch-stage" aria-label="Current round">
        {status === 'loading' && <p className="watch-loading" role="status">Seating the players…</p>}
        {status === 'error' && (
          <div className="model-error" role="alert"><strong>The players couldn’t take their seats.</strong><span>{error}</span><button type="button" onClick={onNewDeal}>Retry</button></div>
        )}
        {status === 'ready' && (
          <>
            <div className="duel watch-duel">
              <div className={`bid-slot human ${outcomeClass('left')}`}>
                {last ? <PlayingCard key={`l-${last.round}`} rank={last.humanBid} suit="spade" className="bid-flip" /> : <span className="watch-empty" aria-hidden="true">?</span>}
                <span>{names.left}</span>
              </div>
              <div className="prize-card-wrap">
                <p className="eyebrow">{last ? `Round ${last.round} prize` : 'First prize'}</p>
                <div className="prize-stack">
                  {(last ? <PlayingCard key={`p-${last.round}`} rank={last.prize} suit="diamond" className="deal-in" /> : upNext ? <PlayingCard rank={upNext} suit="diamond" /> : null)}
                </div>
                {last && last.potValue > last.prize && <span className="carry-badge">pot of {last.potValue}</span>}
              </div>
              <div className={`bid-slot bot ${outcomeClass('right')}`}>
                {last ? <PlayingCard key={`r-${last.round}`} rank={last.botBid} suit="club" className="bid-flip" /> : <span className="watch-empty" aria-hidden="true">?</span>}
                <span>{names.right}</span>
              </div>
            </div>

            <div className="watch-commentary" aria-live="polite" aria-atomic="true">
              <p className="eyebrow">{latest ? `Round ${latest.round}` : 'Commentary'}</p>
              {latest ? latest.lines.map((line) => <p key={line}>{line}</p>) : <p>{introduceRound(match, labelStyle)}</p>}
              {!finished && upNext !== null && latest && <p className="watch-next">{introduceRound(match, labelStyle)}</p>}
              {carryStack.length > 0 && !finished && <p className="watch-next">Carried in the pot: {carryStack.map(label).join(', ')}.</p>}
            </div>

            <div className="watch-controls">
              {!finished && (
                <>
                  <button className="primary-button" type="button" onClick={() => setPlaying((value) => !value)} aria-pressed={playing}>
                    {playing ? 'Pause' : 'Play on'}
                  </button>
                  <button className="secondary-button" type="button" onClick={() => void playRound()} disabled={stepping}>
                    {stepping ? 'Dealing…' : 'Next round'}
                  </button>
                  <div className="watch-speed" role="group" aria-label="Speed">
                    {(Object.keys(SPEED_LABELS) as WatchSpeed[]).map((option) => (
                      <button key={option} type="button" aria-pressed={speed === option} onClick={() => setSpeed(option)}>{SPEED_LABELS[option]}</button>
                    ))}
                  </div>
                </>
              )}
              <button className="secondary-button" type="button" onClick={onNewDeal}>New deal</button>
            </div>
            {error && <p className="inline-error" role="alert">{error}</p>}

            <p className="watch-points">{finished ? 'Final' : `${pointsInPlay(match.humanScore, match.botScore)} points still in play`}{clinchedBy && !finished ? ` · ${names[clinchedBy]} has clinched it` : ''}</p>
            <PrizeStrip statuses={statuses} names={{ human: names.left, bot: names.right }} />
          </>
        )}
      </section>

      {finished && (
        <section className="watch-summary" aria-labelledby="watch-summary-title">
          <p className="eyebrow">Match complete</p>
          <h2 id="watch-summary-title">{winnerName ? `${winnerName} wins ${Math.max(match.humanScore, match.botScore)}–${Math.min(match.humanScore, match.botScore)}.` : `An even table, ${match.humanScore}–${match.botScore}.`}</h2>
          <ScoreChart match={match} names={names} />
          <div className="watch-controls">
            <button className="primary-button" type="button" onClick={onNewDeal}>Watch another deal</button>
            <button className="secondary-button" type="button" onClick={onExit}>Back to home</button>
          </div>
        </section>
      )}

      {comments.length > 0 && (
        <section className="watch-log" aria-labelledby="watch-log-title">
          <h2 id="watch-log-title">Round by round</h2>
          <ol>
            {[...comments].reverse().map((entry) => {
              const round = match.history[entry.round - 1]
              return (
                <li key={entry.round}>
                  <span className="watch-log-round">{entry.round.toString().padStart(2, '0')}</span>
                  <span className="watch-log-bids">{names.left} {label(round.humanBid)} · {names.right} {label(round.botBid)}</span>
                  <span className="watch-log-text">{entry.lines.join(' ')}</span>
                </li>
              )
            })}
          </ol>
        </section>
      )}
    </main>
  )
}
