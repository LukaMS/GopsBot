import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { rankLabel, STANDARD_ORDER, STANDARD_TIES, type MatchState, type Rank } from '../game/engine'
import { rankFromKey } from '../game/keys'
import type { Settings } from '../game/storage'
import { carriedPrizes, discardedPoints, matchOutlook, prizeStatuses, scoresBeforeLastRound } from '../game/table'
import { AppMark } from './AppMark'
import { ConfirmDialog } from './ConfirmDialog'
import { usePrefersReducedMotion, useTicker } from './motion'
import { PlayingCard } from './PlayingCard'
import { SettingsDialog } from './SettingsDialog'
import { BotHand, PrizeQueue, PrizeStrip } from './TableInfo'
import { Tutorial } from './Tutorial'
import { REVEAL_SCALE, type Reveal } from './useReveal'

/** Who sits across the table: a bot's persona or a friend (plan 7.2). */
export interface TableRival {
  readonly name: string
  /** After their name above the prize: the bot's tier, or "Friend". */
  readonly tag: string
  readonly crest: (size: number, className?: string) => ReactNode
}

interface GameTableProps {
  /** The match with the player in the `human` seat. While a round is revealed it already holds that round. */
  readonly match: MatchState
  readonly rival: TableRival
  readonly reveal: Reveal | null
  readonly onSkipReveal: () => void
  /** The player can't bid now, because the bid is in (or the remaining cards are playing themselves). */
  readonly busy: boolean
  /** What the bid button says meanwhile. */
  readonly busyLabel?: string
  /** The line under the prize between reveals; by default it asks for a card. */
  readonly status?: ReactNode
  /**
   * Against a friend: the bids lying face down. `mine` is the player's own sealed card. A friend's
   * table is also a fair one: whatever the settings say, it shows no helpers and no list of the cards
   * played, so neither player sees more than the other.
   */
  readonly sealed?: { readonly mine: Rank | null; readonly rival: boolean }
  readonly onBid: (rank: Rank) => void
  /** Plays the remaining cards lowest first; offered once the result is decided. */
  readonly onFinish: () => void
  /** The GOPS button. A match that can be resigned asks about that instead. */
  readonly onLeave: () => void
  readonly onResign?: () => void
  readonly settings: Settings
  readonly onSettingsChange: (changes: Partial<Settings>) => void
  readonly onRulesClosed: () => void
  readonly error?: string | null
  /** What is said above the hand (the coach's notes, or a lost connection), its button beside the hand's heading, and the cards it marks. */
  readonly notes?: ReactNode
  readonly handAction?: ReactNode
  readonly hinted?: ReadonlySet<Rank>
  /** The bot's last answer, as data attributes for the tests. */
  readonly engineReadout?: { readonly latencyMs: number | null; readonly engine: string | null }
}

function SettingsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <g stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><path d="M2 4h12M2 8h12M2 12h12" /></g>
      <g fill="var(--felt-deep)" stroke="currentColor" strokeWidth="1.4"><circle cx="5" cy="4" r="1.7" /><circle cx="11" cy="8" r="1.7" /><circle cx="7" cy="12" r="1.7" /></g>
    </svg>
  )
}

function FlagIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M3.5 14.5v-13M3.5 2.5h8.5l-2 3 2 3H3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** A score that ticks up to its new value while the pot is swept to the winner. */
function ScoreFigure({ value, animate, scale }: { readonly value: number; readonly animate: boolean; readonly scale: number }) {
  return <strong>{useTicker(value, animate, 550 * scale, 400 * scale)}</strong>
}

/** A friend match's bid before the reveal: a card lying face down, or an empty place while there is none. */
function SealedBid({ side, name, down }: { readonly side: 'human' | 'bot'; readonly name: string; readonly down: boolean }) {
  return (
    <div className={`bid-slot ${side}`}>
      <div className={`sealed-card ${down ? 'down' : 'empty'}`}><span className="sr-only">{down ? 'Face-down bid:' : 'No bid yet:'}</span></div>
      <span className="seat-name">{name}</span>
    </div>
  )
}

/**
 * The table during a match, whoever the rival is: it shows the match it is given and reports the
 * player's bids. The match flow lives with its owner, `App` for a bot and `FriendMatch` for a friend.
 */
export function GameTable({
  match, rival, reveal, onSkipReveal, busy, busyLabel = 'Card locked in', status, sealed, onBid, onFinish, onLeave, onResign, settings, onSettingsChange, onRulesClosed,
  error = null, notes, handAction, hinted, engineReadout,
}: GameTableProps) {
  const [chosen, setChosen] = useState<Rank | null>(null)
  /** Below 920 px the ledger is a bottom sheet; this tracks whether it is open. */
  const [ledgerOpen, setLedgerOpen] = useState(false)
  const [showRules, setShowRules] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [confirmResign, setConfirmResign] = useState(false)
  const ledgerToggleRef = useRef<HTMLButtonElement | null>(null)
  const ledgerCloseRef = useRef<HTMLButtonElement | null>(null)
  const reducedMotion = usePrefersReducedMotion()

  const label = (rank: Rank) => rankLabel(rank, settings.cardLabels)
  const revealing = reveal !== null
  const idle = !busy && !revealing
  const locked = sealed?.mine ?? null
  const fair = sealed !== undefined
  const helpers = settings.helpers && !fair
  // A played card leaves the hand, which clears the choice.
  const selectedBid = chosen !== null && match.remainingHumanBids.includes(chosen) ? chosen : null

  function bid() {
    if (selectedBid !== null && idle) onBid(selectedBid)
  }

  function finish() {
    setChosen(null)
    onFinish()
  }

  function onCardClick(rank: Rank) {
    if (selectedBid === rank && settings.tapToPlay) bid()
    else setChosen(rank)
  }

  function closeLedger() {
    setLedgerOpen(false)
    ledgerToggleRef.current?.focus()
  }

  const onGameKey = useEffectEvent((event: KeyboardEvent) => {
    if (match.phase === 'complete' || showRules || ledgerOpen || showSettings || confirmResign) return
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const target = event.target instanceof HTMLElement ? event.target : null
    if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
    if (revealing) {
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault()
        onSkipReveal()
      }
      return
    }
    if (busy) return
    if (event.key === 'Escape') {
      setChosen(null)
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
      bid()
      return
    }
    const rank = rankFromKey(event.key)
    if (rank !== null && match.remainingHumanBids.includes(rank)) {
      event.preventDefault()
      setChosen(rank)
      // Focus follows the chosen card, so Enter and Tab continue from it.
      document.querySelector<HTMLElement>(`.human-hand [data-rank="${rank}"]`)?.focus({ preventScroll: true })
    }
  })

  // Before the first paint, so that not even a key pressed at once is lost.
  useLayoutEffect(() => {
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
  const ruleChips = [open && 'Open order', discard && 'Ties discard'].filter((chip): chip is string => Boolean(chip))
  // Open order: the prizes after the one on the table. While a round resolves the next prize isn't dealt yet, so it leads the queue.
  const queue = result && match.currentPrize !== null ? [match.currentPrize, ...match.remainingPrizes] : match.remainingPrizes
  const statuses = prizeStatuses(shownHistory, result ? (flipping ? result.prize : null) : match.currentPrize, match.phase === 'complete' && !flipping, deck)
  const shownDiscarded = discardedPoints(shownHistory)
  const outlook = matchOutlook(shownScores.humanScore, shownScores.botScore, deck, shownDiscarded)
  const canFinish = match.phase === 'awaiting_bid' && !revealing && matchOutlook(match.humanScore, match.botScore, deck, discardedPoints(match.history)) !== 'open' && match.remainingHumanBids.length > 1
  const outcome = result?.winner ?? null
  const lastRound = match.history.at(-1)
  const prompt = outlook === 'human-clinched' ? `You’ve won: ${rival.name} can’t catch up.`
    : outlook === 'bot-clinched' ? `${rival.name} has won: you can’t catch up.`
      : lastRound ? `Last round: you ${label(lastRound.humanBid)}, ${rival.name} ${label(lastRound.botBid)}.`
        : 'Choose a card. Both bids turn over together.'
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
  /** Face-down bids lie on the table from the first one until the reveal turns them over. */
  const showSealed = sealed !== undefined && !revealing && (sealed.mine !== null || sealed.rival)

  return (
    <main className="game-shell" data-last-inference-ms={engineReadout?.latencyMs?.toFixed(3)} data-bot-engine={engineReadout?.engine ?? undefined} data-deck-size={deck} data-tie-rule={match.tieRule ?? STANDARD_TIES} data-prize-order={match.prizeOrder ?? STANDARD_ORDER} data-rounds-played={shownHistory.length} style={{ '--motion-scale': motionScale } as CSSProperties}>
      <header className="game-topbar">
        <button className="brand-button" type="button" onClick={onResign ? () => setConfirmResign(true) : onLeave} aria-label="Return to home"><AppMark /><span className="brand-name">GOPS</span></button>
        <section className="score-ribbon" aria-label="Score">
          <div className="score"><span className="seat-name">You</span><ScoreFigure value={shownScores.humanScore} animate={tickScores} scale={motionScale} />{scoreDelta('human')}</div>
          <div className="round-marker">
            <span className="round-count"><span className="round-word">Round</span> <strong>{shownRound}</strong> <span>of {deck}</span></span>
            {ruleChips.length > 0 && <span className="rule-chip" title={[open && 'Every prize is face up from the start', discard && 'A tied prize is lost: nobody scores it'].filter(Boolean).join('. ')}>{ruleChips.map((chip) => <span key={chip} className="rule-part">{chip}</span>)}</span>}
          </div>
          <div className="score bot-score"><span className="seat-name">{rival.name}</span><ScoreFigure value={shownScores.botScore} animate={tickScores} scale={motionScale} />{scoreDelta('bot')}</div>
        </section>
        <div className="game-actions">
          {onResign && <button className="icon-button" type="button" onClick={() => setConfirmResign(true)} aria-label="Resign" title="Resign"><FlagIcon /></button>}
          {!fair && (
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
          )}
          <button className="icon-button" type="button" onClick={() => setShowSettings(true)} aria-label="Settings" title="Settings"><SettingsIcon /></button>
          <button className="icon-button" type="button" onClick={() => setShowRules(true)} aria-label="How to play" title="How to play">?</button>
        </div>
      </header>

      <div className={`game-layout ${fair ? 'fair' : ''}`.trim()}>
        {ledgerOpen && <div className="ledger-backdrop" onClick={closeLedger} aria-hidden="true" />}
        {!fair && (
          <aside id="round-ledger" className={`history-panel ${ledgerOpen ? 'open' : ''}`} aria-label="Ledger">
            <div className="panel-heading">
              <span>Ledger</span><strong>{shownHistory.length} of {deck}</strong>
              <button ref={ledgerCloseRef} className="ledger-close" type="button" onClick={closeLedger} aria-label="Close ledger">×</button>
            </div>
            {shownHistory.length === 0 ? (
              <div className="empty-history"><span aria-hidden="true">♢</span><p>Each round is listed here once it’s played.</p></div>
            ) : (
              <ol className="history-list">
                {[...shownHistory].reverse().map((round) => (
                  <li key={round.round}>
                    <span className="ledger-round">{round.round}</span>
                    <span className="ledger-prize" title={round.potValue > round.prize ? `The pot was ${round.potValue} with the carried points` : undefined}>
                      <i aria-hidden="true">♦</i>{label(round.prize)}
                      {round.potValue > round.prize && <small>+{round.potValue - round.prize}</small>}
                    </span>
                    <b className={round.winner}>{round.winner === 'tie' ? 'Tie' : round.winner === 'human' ? 'Won' : 'Lost'}</b>
                    <span className="ledger-bids">You {label(round.humanBid)} · {rival.name} {label(round.botBid)}</span>
                    <strong>{round.winner === 'tie' ? (round.carriedAfter > 0 ? `${round.carriedAfter} carried` : `${round.potValue} lost`) : `${round.awarded} ${round.awarded === 1 ? 'pt' : 'pts'}`}</strong>
                  </li>
                ))}
              </ol>
            )}
          </aside>
        )}

        <section
          className={`table ${revealing ? 'is-revealing' : ''} ${showSealed ? 'has-sealed' : ''}`}
          aria-label="Game table"
          onClick={revealing ? onSkipReveal : undefined}
        >
          <div className="table-board">
            <div className="bot-zone">
              <div className="player-label">{rival.crest(22, 'zone-crest')}<span className="rival-name seat-name">{rival.name}</span><span className="rival-tag">{rival.tag}</span></div>
              {helpers && <BotHand remaining={match.remainingBotBids} justPlayed={result?.botBid ?? null} deckSize={deck} owner={rival.name} />}
            </div>

            <div className="prize-zone">
              <div className={`duel ${sealed ? 'from-sealed' : ''}`}>
                <div className="prize-deck" aria-hidden="true"><span>{match.remainingPrizes.length}</span></div>
                {result && (
                  <div className={`bid-slot human ${bidClass('human')}`}>
                    <PlayingCard key={`h-${result.round}`} rank={result.humanBid} suit="spade" className="bid-flip" />
                    <span className="seat-name">You</span>
                  </div>
                )}
                {showSealed && <SealedBid side="human" name="You" down={sealed.mine !== null} />}
                <div className={`prize-card-wrap ${settling && outcome ? `sweep-${outcome}` : ''}`}>
                  <p className="eyebrow">{shownCarry ? `Pot: ${shownCarry + shownPrize} points` : 'Prize'}</p>
                  <div className="prize-stack">
                    {carryStack.length > 0 && (
                      <div className="carry-stack" aria-hidden="true">
                        {carryStack.map((prize, index) => (
                          <span key={prize} className="carry-card" style={{ '--stack': Math.min(carryStack.length - index, 4) } as CSSProperties}>{label(prize)}</span>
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
                    <span className="seat-name">{rival.name}</span>
                  </div>
                )}
                {showSealed && <SealedBid side="bot" name={rival.name} down={sealed.rival} />}
              </div>
              <div className="bid-reveal" aria-live="polite">
                {flipping && result && <span>You {label(result.humanBid)} · {rival.name} {label(result.botBid)}</span>}
                {settling && result && (
                  <span className={`round-call ${result.winner}`}>
                    {result.winner === 'tie' ? `Tied at ${label(result.humanBid)}: ${result.potValue} ${result.potValue === 1 ? 'point' : 'points'} ${result.carriedAfter > 0 ? (result.potValue === 1 ? 'carries over' : 'carry over') : (result.potValue === 1 ? 'is lost' : 'are lost')}` : `${result.winner === 'human' ? 'You take' : `${rival.name} takes`} ${result.awarded} ${result.awarded === 1 ? 'point' : 'points'}`}
                  </span>
                )}
                {!revealing && (status ?? <span>{prompt}</span>)}
              </div>
            </div>

            {open && match.phase === 'awaiting_bid' && <PrizeQueue order={queue} />}
            {helpers && <PrizeStrip statuses={statuses} ties={match.tieRule} names={{ bot: rival.name }} />}
          </div>

          <div className="human-zone" style={{ '--hand-row': handRow, '--hand-count': handCount } as CSSProperties}>
            {notes}
            <div className="hand-heading">
              <span>Your hand</span>
              <span className="hand-status">
                {locked !== null ? `${label(locked)} is locked in` : selectedBid ? `${label(selectedBid)} selected${settings.tapToPlay ? ' · tap again to play' : ''}` : ''}
              </span>
            </div>
            <div className="human-hand">
              {match.remainingHumanBids.map((rank) => (
                <PlayingCard
                  key={rank}
                  rank={rank}
                  suit="spade"
                  selected={selectedBid === rank && locked === null}
                  className={[hinted?.has(rank) && 'hinted', locked === rank && !revealing && 'locked'].filter(Boolean).join(' ')}
                  disabled={!idle}
                  onClick={() => onCardClick(rank)}
                  compact
                />
              ))}
            </div>
            <div className="bid-row">
              {handAction}
              <button className="bid-button" type="button" disabled={selectedBid === null || !idle} onClick={bid}>
                {busy ? busyLabel : selectedBid ? `Play ${label(selectedBid)}` : 'Choose a card'}
              </button>
              {canFinish && <button className="table-button" type="button" disabled={busy} onClick={finish} title="Play the remaining rounds at once, lowest card first">Finish now</button>}
            </div>
            <p className="key-hint" aria-hidden="true"><kbd>A</kbd>–<kbd>{rankLabel(deck as Rank)}</kbd> choose{deck >= 10 && <> · <kbd>T</kbd> for 10</>} · <kbd>Enter</kbd> play · <kbd>Space</kbd> skip the reveal</p>
            {error && <div className="inline-error" role="alert">{error} <button type="button" onClick={selectedBid === null && canFinish ? finish : bid}>Try again</button></div>}
          </div>
        </section>
      </div>
      {showRules && <Tutorial onClose={() => { setShowRules(false); onRulesClosed() }} />}
      {showSettings && <SettingsDialog online={fair} settings={settings} onChange={onSettingsChange} onClose={() => setShowSettings(false)} />}
      {confirmResign && onResign && (
        <ConfirmDialog
          title="Resign this match?"
          confirmLabel="Resign"
          cancelLabel="Keep playing"
          onConfirm={() => { setConfirmResign(false); onResign() }}
          onCancel={() => setConfirmResign(false)}
          tone="danger"
        >
          <p>{rival.name} wins the match, whatever the score is now.</p>
        </ConfirmDialog>
      )}
    </main>
  )
}
