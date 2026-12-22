import { useEffect, useEffectEvent, useState, type ReactNode } from 'react'
import { applyBidPair, type MatchState, type Rank } from '../game/engine'
import { discardedPoints } from '../game/table'
import type { Settings } from '../game/storage'
import { FriendSession } from '../net/friendSession'
import { SeatProblem, type FriendLink, type TakeSeat } from '../net/localRoom'
import { endedProblem } from '../net/onlineRoom'
import type { MatchRules, Seat } from '../net/protocol'
import type { FaultCode, LocalView } from '../net/session'
import { FriendCrest } from './Crest'
import { GameTable } from './GameTable'
import { useReveal } from './useReveal'

/** What the session last reported. */
interface Table {
  readonly view: LocalView
  readonly locked: Rank | null
  readonly finishing: boolean
}

interface FriendMatchProps {
  readonly link: FriendLink
  /** Takes a seat in the room and connects it. It must be the same function on every render. */
  readonly takeSeat: TakeSeat
  readonly settings: Settings
  readonly onSettingsChange: (changes: Partial<Settings>) => void
  readonly onRulesClosed: () => void
  readonly onExit: () => void
}

const SEAT_NAMES: Readonly<Record<Seat, string>> = { host: 'Player 1', guest: 'Player 2' }

function rulesLine({ deckSize, tieRule, prizeOrder }: MatchRules): string {
  return `${deckSize} cards · ${prizeOrder === 'open' ? 'open hand' : 'hidden order'} · ties ${tieRule}`
}

function faultText(code: FaultCode, online: boolean): string {
  if (code === 'version') return `The two of you are running different versions of the game. Reload ${online ? 'the page on both devices' : 'both tabs'} and start again.`
  if (code === 'gap') return `The two ${online ? 'browsers' : 'tabs'} lost track of each other.`
  return 'A move arrived that the rules don’t allow, so the match can’t go on.'
}

function lobbyText(seat: Seat | null, online: boolean): string {
  if (!online) return seat === 'host' ? 'The match starts when the other seat is taken, in a second tab of this browser.' : 'Waiting for the other tab to deal.'
  if (seat === null) return 'Connecting to the room.'
  return seat === 'host' ? 'The match starts when your friend opens this address:' : 'Waiting for your friend to deal.'
}

/** The card shown when there is no table to show: before the deal, after the match, or when it can't go on. */
function FriendCard({ eyebrow, title, children, action }: { readonly eyebrow: string; readonly title: string; readonly children: ReactNode; readonly action: ReactNode }) {
  return (
    <main className="results-page">
      <div className="results-card">
        <FriendCrest size={64} className="results-crest" />
        <p className="eyebrow">{eyebrow}</p>
        <h1 className="friend-title">{title}</h1>
        {children}
        <div className="results-actions">{action}</div>
      </div>
    </main>
  )
}

/**
 * A match against a friend (plan 7.2). The session holds the truth and may run ahead of the screen:
 * `shown` follows it one round at a time, each through the same reveal as a bot's match. Nothing
 * here is saved, so the bot's saved match and record are never touched.
 */
export function FriendMatch({ link, takeSeat, settings, onSettingsChange, onRulesClosed, onExit }: FriendMatchProps) {
  const { reveal, play, skip, cancel, sound } = useReveal(settings)
  const [seat, setSeat] = useState<Seat | null>(null)
  const [session, setSession] = useState<FriendSession | null>(null)
  const [table, setTable] = useState<Table | null>(null)
  const [shown, setShown] = useState<MatchState | null>(null)
  /** The session has ended and its last round has been shown. */
  const [over, setOver] = useState(false)
  const [problem, setProblem] = useState<SeatProblem | null>(null)
  const online = link.room !== undefined

  const playRound = useEffectEvent(play)
  const cancelReveal = useEffectEvent(cancel)
  const dealSound = useEffectEvent(() => sound('deal'))
  const joinAs = useEffectEvent((taken: Seat) => link.name ?? SEAT_NAMES[taken])
  const hostRules = useEffectEvent(() => link.rules)

  useEffect(() => {
    let left = false
    let live: FriendSession | null = null
    let release: (() => void) | null = null
    let onScreen: MatchState | null = null
    let following = false

    const show = (match: MatchState) => {
      onScreen = match
      setShown(match)
    }

    /** Brings the screen up to the session, one reveal per round; a finishing player skips the reveals. */
    async function follow(current: FriendSession) {
      if (following) return
      following = true
      for (;;) {
        const target = current.view.match
        if (!target) break
        if (!onScreen) {
          show(target)
          dealSound()
          continue
        }
        const round = target.history[onScreen.history.length]
        if (!round) break
        if (current.finishing) {
          show(target)
          continue
        }
        const next = applyBidPair(onScreen, round.humanBid, round.botBid)
        show(next)
        await playRound(round)
        if (left) return
        if (next.phase !== 'complete') dealSound()
      }
      following = false
      if (current.shared.status === 'finished' || current.shared.status === 'fault') setOver(true)
    }

    async function join() {
      // Strict mode mounts twice; the first mount has left by now and must not take a seat.
      await Promise.resolve()
      if (left) return
      try {
        const taken = await takeSeat()
        if (!taken) {
          if (!left) setProblem(new SeatProblem('No seat for you.', 'Two tabs are already sitting at this table. Close one of them first.'))
          return
        }
        if (left) {
          taken.transport.close()
          taken.release()
          return
        }
        release = taken.release
        const current = new FriendSession({ room: taken.room, seat: taken.seat, name: joinAs(taken.seat), transport: taken.transport })
        live = current
        void taken.transport.ended?.then((reason) => {
          // A match that is over keeps its result on the screen.
          if (left || current.shared.status === 'finished' || current.shared.status === 'fault') return
          cancelReveal()
          setProblem(endedProblem(reason))
        })
        current.subscribe((view) => {
          setTable({ view, locked: current.lockedBid, finishing: current.finishing })
          void follow(current)
        })
        setSeat(taken.seat)
        setSession(current)
        if (taken.seat === 'host') {
          // The host's hello goes out first; the rules must follow it and come before the deal.
          await taken.transport.ready
          if (left) return
          current.setRules(hostRules())
        }
        current.ready()
      } catch (caught) {
        if (!left) setProblem(caught instanceof SeatProblem ? caught : new SeatProblem('No seat for you.', caught instanceof Error ? caught.message : 'The table could not be opened.'))
      }
    }

    void join()
    return () => {
      left = true
      cancelReveal()
      live?.close()
      release?.()
    }
  }, [takeSeat])

  const leaveButton = <button className="primary-button" type="button" onClick={onExit}>Back to home</button>
  const view = table?.view ?? null
  const friend = view?.rival?.name.trim() || 'Your friend'

  if (problem) {
    return <FriendCard eyebrow="Play a friend" title={problem.title} action={leaveButton}><p className="results-copy" role="alert">{problem.message}</p></FriendCard>
  }

  if (view?.lostSecret) {
    // Only a reload in mid-round gets here; plan 7.5 saves the sealed bid so it can't.
    const giveUp = () => {
      if (session?.shared.status === 'playing') session.resign()
      onExit()
    }
    return (
      <FriendCard eyebrow="Play a friend" title="Your bid is lost." action={<button className="primary-button" type="button" onClick={giveUp}>Resign and leave</button>}>
        <p className="results-copy" role="alert">This tab was reloaded after you bid, and it no longer knows which card you sealed. The match can’t go on from here.</p>
      </FriendCard>
    )
  }

  if (over && view?.fault) {
    return (
      <FriendCard eyebrow="Friend match" title="The match stopped." action={leaveButton}>
        <p className="results-copy" role="alert">{faultText(view.fault.code, online)} Nobody wins or loses.</p>
      </FriendCard>
    )
  }

  if (over && view?.outcome && view.match) {
    const { result, by } = view.outcome
    const { match } = view
    const discarded = discardedPoints(match.history)
    return (
      <FriendCard eyebrow={`Friend match · ${rulesLine(view.rules)}`} title={result === 'draw' ? 'An even table.' : result === 'win' ? 'You take it.' : `${friend} takes it.`} action={leaveButton}>
        {by === 'resign' && <p className="results-copy">{result === 'win' ? friend : 'You'} resigned in round {match.round}.</p>}
        <div className="final-score">
          <div><span>You</span><strong>{match.humanScore}</strong></div>
          <span>—</span>
          <div><span className="seat-name">{friend}</span><strong>{match.botScore}</strong></div>
        </div>
        {match.phase === 'complete' && match.carriedPot > 0 && <p className="unclaimed-note">{match.carriedPot} points remained unclaimed after the final tie.</p>}
        {discarded > 0 && <p className="unclaimed-note">Ties discarded {discarded} {discarded === 1 ? 'point' : 'points'}.</p>}
        <p className="results-rival">Friend matches don’t count in your record against the bots.</p>
      </FriendCard>
    )
  }

  if (!shown || !table || !session || !view) {
    const waiting = seat === 'host'
    return (
      <FriendCard
        eyebrow={`Play a friend · ${online ? `Room ${link.room}` : 'Two tabs'}`}
        title={waiting ? 'One seat is free.' : 'Taking a seat…'}
        action={(
          <>
            {waiting && !online && <a className="primary-button" href={`${window.location.pathname}?friend=local`} target="_blank" rel="noopener">Open the second tab <span aria-hidden="true">↗</span></a>}
            <button className="secondary-button" type="button" onClick={onExit}>Leave</button>
          </>
        )}
      >
        <p className="results-copy" role="status">{lobbyText(seat, online)}</p>
        {waiting && online && <p className="friend-address">{`${window.location.origin}${window.location.pathname}?room=${link.room}`}</p>}
        {waiting && <p className="results-rival">{rulesLine(link.rules)}</p>}
      </FriendCard>
    )
  }

  const { locked, finishing } = table
  const waitingLine = (text: string) => <span className="thinking"><i /><i /><i /> {text}</span>
  const status = finishing
    ? waitingLine(`Playing your lowest cards. Waiting for ${friend}`)
    : locked !== null
      ? view.rivalSealed ? <span>Both bids are in.</span> : waitingLine(`Waiting for ${friend}`)
      : view.rivalSealed ? <span className="rival-has-bid">{friend} has bid. Choose your card.</span> : undefined

  return (
    <GameTable
      match={shown}
      rival={{ name: friend, seat: friend, tag: 'Friend', pillClass: 'friend', clinched: `${friend} has clinched it`, crest: (size, className) => <FriendCrest size={size} className={className} /> }}
      reveal={reveal}
      onSkipReveal={skip}
      busy={locked !== null || finishing || view.phase !== 'bidding'}
      status={status}
      sealed={{ mine: locked, rival: view.rivalSealed }}
      onBid={(rank) => session.bid(rank)}
      onFinish={() => session.finish()}
      onLeave={onExit}
      onResign={() => {
        // The match may have ended while the question was open.
        if (session.shared.status !== 'playing') return
        session.resign()
        cancel()
      }}
      settings={settings}
      onSettingsChange={onSettingsChange}
      onRulesClosed={onRulesClosed}
    />
  )
}
