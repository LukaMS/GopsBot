import { useEffect, useEffectEvent, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { rankLabel, STANDARD_ORDER, STANDARD_TIES, type MatchState, type Rank } from '../game/engine'
import { rankFromKey } from '../game/keys'
import type { Settings } from '../game/storage'
import { carriedPrizes, discardedPoints, matchOutlook, OUTLOOK_COPY, pointsInPlay, prizeStatuses, scoresBeforeLastRound } from '../game/table'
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
  /** What the table calls them beside their score, their bids and their cards: "Bot", or a friend's name. */
  readonly seat: string
  /** After their name in the top bar: the bot's tier, or "Friend". */
  readonly tag: string
  /** The bot's style of play, beside its hand. */
  readonly style?: string
  /** The top bar pill's modifier class. */
  readonly pillClass: string
  readonly clinched: string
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
  /** Against a friend: the bids lying face down. `mine` is the player's own sealed card. */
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

/** A score that ticks up to its new value while the pot is swept to the winner. */
function ScoreFigure({ value, animate, scale }: { readonly value: number; readonly animate: boolean; readonly scale: number }) {
  return <strong>{useTicker(value, animate, 550 * scale, 400 * scale)}</strong>
}

/** A friend match's bid before the reveal: a card lying face down, or an empty place while there is none. */
function SealedBid({ side, name, down }: { readonly side: 'human' | 'bot'; readonly name: string; readonly down: boolean }) {
  return (
    <div className={`bid-slot ${side}`}>
      <div className={`sealed-card ${down ? 'down' : 'empty'}`}><span className="sr-only">{down ? 'Face-down bid:' : 'No bid yet:'}</span></div>
      <span className={side === 'bot' ? 'seat-name' : undefined}>{name}</span>
    </div>
  )
}

/**
 * The table during a match, whoever the rival is: it shows the match it is given and reports the
 * player's bids. The match flow lives with its owner, `App` for a bot and `FriendMatch` for a friend.
 */
export function GameTable({
  match, rival, reveal, onSkipReveal, busy, busyLabel = 'Bid locked…', status, sealed, onBid, onFinish, onLeave, onResign, settings, onSettingsChange, onRulesClosed,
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
    <main className="game-shell" data-last-inference-ms={engineReadout?.latencyMs?.toFixed(3)} data-bot-engine={engineReadout?.engine ?? undefined} data-deck-size={deck} data-tie-rule={match.tieRule ?? STANDARD_TIES} data-prize-order={match.prizeOrder ?? STANDARD_ORDER} style={{ '--motion-scale': motionScale } as CSSProperties}>
      <header className="game-topbar">
        <button className="brand-button" type="button" onClick={onResign ? () => setConfirmResign(true) : onLeave} aria-label="Return to home"><AppMark /><span>GOPS</span></button>
        <div className="round-marker"><span className="round-word">Round</span><strong>{shownRound.toString().padStart(2, '0')}</strong><span>/ {deck}</span>{ruleChips.length > 0 && <span className="rule-chip" title={[open && 'Every prize is face up from the start', discard && 'A tied prize is lost: nobody scores it'].filter(Boolean).join('. ')}>{ruleChips.map((chip) => <span key={chip} className="rule-part">{chip}</span>)}</span>}</div>
        <div className="game-actions">
          <span className={`difficulty-pill ${rival.pillClass}`} role="img" aria-label={`Rival: ${rival.name}, ${rival.tag}`}>{rival.crest(22)}<span className="pill-name">{rival.name}</span><span className="pill-tier">{rival.tag}</span></span>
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
          <button className="icon-button" type="button" onClick={() => setShowRules(true)} aria-label="Open rules">?</button>
        </div>
      </header>

      <section className="score-ribbon" aria-label="Score">
        <div><span>You</span><ScoreFigure value={shownScores.humanScore} animate={tickScores} scale={motionScale} />{scoreDelta('human')}</div>
        {settings.countingAids ? (
          <p className={`table-status ${outlook}`}>{outlook === 'open' ? `${left} pts still in play` : outlook === 'human-clinched' ? OUTLOOK_COPY[outlook] : rival.clinched}</p>
        ) : (
          <p className="table-status">{shownCarry > 0 ? `${shownCarry} pts carried` : discard ? 'Ties discard the prize' : 'The table is clear'}</p>
        )}
        <div className="bot-score"><ScoreFigure value={shownScores.botScore} animate={tickScores} scale={motionScale} /><span className={sealed ? 'seat-name' : undefined}>{rival.seat}</span>{scoreDelta('bot')}</div>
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
                  <span className="ledger-bids">You {label(round.humanBid)} · <span className={sealed ? 'seat-name' : undefined}>{rival.seat}</span> {label(round.botBid)}</span>
                  <strong>{round.winner === 'tie' ? (round.carriedAfter > 0 ? `${round.carriedAfter} carried` : `${round.potValue} discarded`) : `${round.awarded} ${round.awarded === 1 ? 'pt' : 'pts'}`}</strong>
                </li>
              ))}
            </ol>
          )}
        </aside>

        <section
          className={`table ${revealing ? 'is-revealing' : ''} ${showSealed ? 'has-sealed' : ''}`}
          aria-label="Game table"
          onClick={revealing ? onSkipReveal : undefined}
        >
          <div className="bot-zone">
            <div className="player-label">{rival.crest(20, 'zone-crest')}<span className="rival-name">{rival.name}</span>{rival.style && <span className="rival-style">{rival.style}</span>}<span className="zone-count">{match.remainingBotBids.length} left</span></div>
            {settings.countingAids && <BotHand remaining={match.remainingBotBids} justPlayed={result?.botBid ?? null} deckSize={deck} owner={rival.seat} />}
          </div>

          <div className="prize-zone">
            <div className={`duel ${sealed ? 'from-sealed' : ''}`}>
              <div className="prize-deck" aria-hidden="true"><span>{match.remainingPrizes.length}</span></div>
              {result && (
                <div className={`bid-slot human ${bidClass('human')}`}>
                  <PlayingCard key={`h-${result.round}`} rank={result.humanBid} suit="spade" className="bid-flip" />
                  <span>You</span>
                </div>
              )}
              {showSealed && <SealedBid side="human" name="You" down={sealed.mine !== null} />}
              <div className={`prize-card-wrap ${settling && outcome ? `sweep-${outcome}` : ''}`}>
                <p className="eyebrow">{shownCarry ? `Pot worth ${shownCarry + shownPrize}` : 'Current prize'}</p>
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
                  <span className={sealed ? 'seat-name' : undefined}>{rival.seat}</span>
                </div>
              )}
              {showSealed && <SealedBid side="bot" name={rival.seat} down={sealed.rival} />}
            </div>
            <div className="bid-reveal" aria-live="polite">
              {flipping && result && <span>You {label(result.humanBid)} · {rival.seat} {label(result.botBid)}</span>}
              {settling && result && (
                <span className={`round-call ${result.winner}`}>
                  {result.winner === 'tie' ? (result.carriedAfter > 0 ? `Tied at ${label(result.humanBid)} — ${result.potValue} pts carry forward` : `Tied at ${label(result.humanBid)} — ${result.potValue} ${result.potValue === 1 ? 'pt is' : 'pts are'} discarded`) : result.winner === 'human' ? `You take ${result.awarded}` : `${rival.seat} takes ${result.awarded}`}
                </span>
              )}
              {!revealing && (status ?? <span>Choose one card. Both bids reveal together.</span>)}
              {revealing && <span className="skip-hint">Tap the table to skip</span>}
            </div>
            {open && match.phase === 'awaiting_bid' && <PrizeQueue order={queue} />}
            {settings.countingAids && <PrizeStrip statuses={statuses} ties={match.tieRule} names={sealed ? { bot: rival.seat } : undefined} />}
          </div>

          <div className="human-zone">
            {notes}
            <div className="hand-heading">
              <div><span className="status-dot human" />YOUR HAND</div>
              <span className="hand-status">
                {locked !== null ? `${label(locked)} is locked in` : selectedBid ? `${label(selectedBid)} selected${settings.tapToPlay ? ' · tap again to play' : ''}` : 'Select a bid'}
                {handAction}
              </span>
            </div>
            <div className="human-hand" style={{ '--hand-row': handRow } as CSSProperties}>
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
            <button className="bid-button" type="button" disabled={selectedBid === null || !idle} onClick={bid}>
              {busy ? busyLabel : selectedBid ? `Play ${label(selectedBid)}` : 'Choose a card'}
              <span aria-hidden="true">↗</span>
            </button>
            {(canFinish || onResign) && (
              <div className="table-actions">
                {canFinish && (
                  <button className="finish-button" type="button" disabled={busy} onClick={finish}>
                    Finish now · {match.remainingHumanBids.length} rounds left
                  </button>
                )}
                {onResign && <button className="finish-button" type="button" onClick={() => setConfirmResign(true)}>Resign</button>}
              </div>
            )}
            <p className="key-hint" aria-hidden="true"><kbd>A</kbd>–<kbd>{rankLabel(deck as Rank)}</kbd> choose{deck >= 10 && <> · <kbd>T</kbd> ten</>} · <kbd>Enter</kbd> play · <kbd>Space</kbd> skip reveal</p>
            {error && <div className="inline-error" role="alert">{error} <button type="button" onClick={selectedBid === null && canFinish ? finish : bid}>Try again</button></div>}
          </div>
        </section>
      </div>
      {showRules && <Tutorial onClose={() => { setShowRules(false); onRulesClosed() }} />}
      {showSettings && <SettingsDialog settings={settings} onChange={onSettingsChange} onClose={() => setShowSettings(false)} />}
      {confirmResign && onResign && (
        <ConfirmDialog
          title="Resign this match?"
          confirmLabel="Resign"
          cancelLabel="Keep playing"
          onConfirm={() => { setConfirmResign(false); onResign() }}
          onCancel={() => setConfirmResign(false)}
          tone="danger"
        >
          <p>{rival.name} wins, whatever the score is now.</p>
        </ConfirmDialog>
      )}
    </main>
  )
}
