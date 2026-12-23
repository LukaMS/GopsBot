import { useEffect, useEffectEvent, useState } from 'react'
import { replayRound, type MatchState, type Rank } from '../game/engine'
import { discardedPoints } from '../game/table'
import type { Settings } from '../game/storage'
import { FriendSession } from '../net/friendSession'
import { SeatProblem, type FriendLink, type TakeSeat } from '../net/localRoom'
import { endedProblem } from '../net/onlineRoom'
import { CLAIM_AFTER_MS, otherSeat, type MatchRules, type Seat } from '../net/protocol'
import { matchFor, type FaultCode, type GameResult, type LocalView } from '../net/session'
import type { RoomEnd } from '../net/transport'
import { FriendCrest } from './Crest'
import { FriendAway, SelfOffline } from './DropOut'
import { FriendCard } from './FriendCard'
import { FriendLobby } from './FriendLobby'
import { FriendRecap, type AnalyzePosition } from './FriendRecap'
import { GameTable } from './GameTable'
import { useElapsed } from './useElapsed'
import { useReveal } from './useReveal'

/** What the session last reported. */
interface Table {
  readonly view: LocalView
  readonly rules: MatchRules
  readonly locked: Rank | null
  readonly finishing: boolean
}

/** A drop-out is shown once it has lasted this long: a reload or a change of network is usually over sooner. */
const SHOW_DROP_MS = 1_500
/** How long to wait for a room before saying that there may be no connection. */
const SLOW_ROOM_MS = 5_000

interface FriendMatchProps {
  readonly link: FriendLink
  /** Takes a seat in the room and connects it. It must be the same function on every render. */
  readonly takeSeat: TakeSeat
  readonly settings: Settings
  readonly onSettingsChange: (changes: Partial<Settings>) => void
  readonly onRulesClosed: () => void
  readonly onExit: () => void
  /** Reads a position under a match's rules, for the coach's review. */
  readonly analyze: AnalyzePosition
  /**
   * Keeps a finished match in the record. It is called as soon as the last bids are in, and again
   * for the same match after a reload. Without it, matches at this table aren't kept.
   */
  readonly onFinished?: (room: string, seat: Seat, friend: string, result: GameResult) => void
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

/**
 * A room with a friend: the lobby, the match and its rematches (plans 7.2 and P7.4). The session
 * holds the truth and may run ahead of the screen: `shown` follows it one round at a time, each
 * through the same reveal as a bot's match. The seat and its secrets are saved by the seat itself
 * (plan P7.5), and a finished match goes to `onFinished` (plan P7.6), so the bot's saved match and
 * record are never touched.
 */
export function FriendMatch({ link, takeSeat, settings, onSettingsChange, onRulesClosed, onExit, analyze, onFinished }: FriendMatchProps) {
  const { reveal, play, skip, cancel, sound } = useReveal(settings)
  const [session, setSession] = useState<FriendSession | null>(null)
  const [table, setTable] = useState<Table | null>(null)
  const [shown, setShown] = useState<MatchState | null>(null)
  /** The session has ended and its last round has been shown. */
  const [over, setOver] = useState(false)
  /** Both asked for a rematch, and its deal is on the way. */
  const [redealing, setRedealing] = useState(false)
  /** Since when the friend, or this browser, has been cut off from the room. */
  const [friendGone, setFriendGone] = useState<number | null>(null)
  const [selfGone, setSelfGone] = useState<number | null>(null)
  /** When the player last chose to go on waiting for the friend, or claimed the win. */
  const [waitedAt, setWaitedAt] = useState(0)
  const [resigning, setResigning] = useState(false)
  const [openedAt] = useState(() => Date.now())
  /** Why the room closed after the match, if it did; there can be no rematch then. */
  const [roomEnd, setRoomEnd] = useState<RoomEnd | null>(null)
  const [problem, setProblem] = useState<SeatProblem | null>(null)
  const online = link.room !== undefined
  const away = friendGone !== null
  const awayShown = useElapsed(friendGone, SHOW_DROP_MS)
  const claimable = useElapsed(friendGone === null ? null : Math.max(friendGone, waitedAt), CLAIM_AFTER_MS)
  const offline = useElapsed(selfGone, SHOW_DROP_MS)
  const slow = useElapsed(openedAt, SLOW_ROOM_MS)

  const playRound = useEffectEvent(play)
  const cancelReveal = useEffectEvent(cancel)
  const dealSound = useEffectEvent(() => sound('deal'))
  const joinAs = useEffectEvent((taken: Seat) => link.name ?? SEAT_NAMES[taken])
  const hostRules = useEffectEvent(() => link.rules)
  const record = useEffectEvent((current: FriendSession, result: GameResult) => {
    onFinished?.(current.room, current.seat, current.view.rival?.name ?? '', result)
  })

  useEffect(() => {
    let left = false
    let live: FriendSession | null = null
    let release: (() => void) | null = null
    let onScreen: MatchState | null = null
    let following = false
    /** Which of the room's matches the screen is on; `null` until the log so far has arrived. */
    let game: number | null = null
    /** How many of the room's finished matches have been handed to the record. */
    let recorded = 0

    const show = (match: MatchState) => {
      onScreen = match
      setShown(match)
      setRedealing(false)
    }

    /** Puts the session's news on the screen. */
    function update(current: FriendSession) {
      // Before the last reveal, so that leaving during it can't lose the result.
      for (const result of current.shared.results.slice(recorded)) {
        recorded += 1
        record(current, result)
      }
      if (game === null) return
      const { view } = current
      setTable({ view, rules: current.rules, locked: current.lockedBid, finishing: current.finishing })
      if (view.game > game) {
        // Both pressed "Rematch", which is a yes to the same rules, so nobody is asked again.
        game = view.game
        onScreen = null
        setShown(null)
        setOver(false)
        setResigning(false)
        setRedealing(true)
        current.ready()
      }
      void follow(current)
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
        const next = replayRound(onScreen, target)
        show(next)
        await playRound(round)
        if (left) return
        if (next.phase !== 'complete') dealSound()
      }
      following = false
      if (current.shared.status === 'finished' || current.shared.status === 'fault') setOver(true)
    }

    /** Takes the seat, however long the network needs. */
    async function sit() {
      for (;;) {
        try {
          return await takeSeat()
        } catch (caught) {
          if (left || !(caught instanceof SeatProblem && caught.retry)) throw caught
        }
      }
    }

    async function join() {
      // Strict mode mounts twice; the first mount has left by now and must not take a seat.
      await Promise.resolve()
      if (left) return
      try {
        const taken = await sit()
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
        const current = new FriendSession({ room: taken.room, seat: taken.seat, name: joinAs(taken.seat), transport: taken.transport, secrets: taken.secrets })
        live = current
        void taken.transport.ended?.then((reason) => {
          if (left) return
          // A match that is over keeps its result on the screen.
          if (current.shared.status === 'finished' || current.shared.status === 'fault') {
            setRoomEnd(reason)
            return
          }
          cancelReveal()
          setProblem(endedProblem(reason))
        })
        const { keep } = taken
        // First of all, so that a sealed bid is saved before anything can go wrong on the screen.
        if (keep) current.subscribe(() => keep(current))
        current.subscribe(() => update(current))
        taken.transport.onPresence(({ online: connected }) => setFriendGone(connected ? null : Date.now()))
        taken.transport.onConnection?.((connected) => {
          setSelfGone(connected ? null : Date.now())
          // While this browser was cut off the friend may have come and gone, so their time starts again.
          if (connected) setFriendGone((since) => (since === null ? null : Date.now()))
        })
        setSession(current)
        // A player who comes back to a room gets its log first, and goes straight to where it is now.
        await taken.transport.ready
        if (left) return
        game = current.view.game
        // The host's hello has gone out, and the rules must follow it. A host who came back keeps the room's.
        if (taken.seat === 'host' && !current.rulesChosen) current.setRules(hostRules())
        if (current.view.phase === 'lobby' && game > 0) {
          // Back between the two rematch requests and the deal, which needs nobody's word again.
          setRedealing(true)
          current.ready()
        }
        update(current)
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

  if (!table && online && slow) {
    const { title, message } = endedProblem('unreachable')
    return <FriendCard eyebrow={`Play a friend · Room ${link.room}`} title={title} action={leaveButton}><p className="results-copy" role="alert">{message}</p></FriendCard>
  }

  if (view?.lostSecret) {
    // Only a reload in mid-round gets here, between two tabs or where the browser couldn't save the bid.
    const giveUp = () => {
      if (session?.shared.status === 'playing') session.resign()
      onExit()
    }
    return (
      <FriendCard eyebrow="Play a friend" title="Your bid is lost." action={<button className="primary-button" type="button" onClick={giveUp}>Resign and leave</button>}>
        <p className="results-copy" role="alert">This page was reloaded after you bid, and the browser no longer knows which card you sealed. The match can’t go on from here.</p>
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

  if (over && session && view?.outcome && view.match) {
    const { result, by } = view.outcome
    const { match, rematch } = view
    const discarded = discardedPoints(match.history)
    /** Why there can be no rematch here, if there can't. */
    const closed = roomEnd ?? (session.hasRoom ? null : 'spent')
    return (
      <FriendCard
        eyebrow={`Friend match · ${rulesLine(view.rules)}`}
        title={result === 'draw' ? 'An even table.' : result === 'win' ? 'You take it.' : `${friend} takes it.`}
        action={(
          <>
            {!closed && <button className="primary-button" type="button" disabled={rematch.me} onClick={() => session.rematch()}>Rematch <span aria-hidden="true">↻</span></button>}
            <button className="secondary-button" type="button" onClick={onExit}>Leave</button>
          </>
        )}
        details={match.history.length > 0 && <FriendRecap key={view.game} mine={match} theirs={matchFor(session.shared, otherSeat(view.seat)) ?? match} rules={view.rules} friend={friend} labels={settings.cardLabels} analyze={analyze} />}
      >
        {by === 'resign' && <p className="results-copy">{result === 'win' ? friend : 'You'} resigned in round {match.round}.</p>}
        {by === 'claim' && <p className="results-copy">{result === 'win' ? `${friend} was gone for two minutes, and you claimed the win in round ${match.round}.` : `You were gone for two minutes, and ${friend} claimed the win in round ${match.round}.`}</p>}
        <div className="final-score">
          <div><span>You</span><strong>{match.humanScore}</strong></div>
          <span>—</span>
          <div><span className="seat-name">{friend}</span><strong>{match.botScore}</strong></div>
        </div>
        {match.phase === 'complete' && match.carriedPot > 0 && <p className="unclaimed-note">{match.carriedPot} points remained unclaimed after the final tie.</p>}
        {discarded > 0 && <p className="unclaimed-note">Ties discarded {discarded} {discarded === 1 ? 'point' : 'points'}.</p>}
        <p className="rematch-status" role="status">
          {closed ? `No rematch in this room. ${endedProblem(closed).message}`
            : offline ? 'You’re offline. Reconnecting automatically.'
              : away ? `${friend} isn’t connected right now.`
              : rematch.me ? `Waiting for ${friend} to accept the rematch.`
                : rematch.rival ? `${friend} wants a rematch.`
                  : 'A rematch keeps the same rules.'}
        </p>
        <p className="results-rival">{onFinished ? 'Saved under “Friends” in your record. It doesn’t count toward your rating or achievements.' : 'Matches between two tabs aren’t saved in your record.'}</p>
      </FriendCard>
    )
  }

  if (!shown || !table || !session || !view) {
    const eyebrow = `Play a friend · ${online ? `Room ${link.room}` : 'Two tabs'}`
    if (!table || !session || !view || redealing || (view.ready.me && view.ready.rival)) {
      return (
        <FriendCard eyebrow={eyebrow} title={view ? 'Dealing the cards…' : 'Taking a seat…'} action={<button className="secondary-button" type="button" onClick={onExit}>Leave</button>}>
          <p className="results-copy" role="status">{view ? (offline ? 'You’re offline. Reconnecting automatically.' : away ? `${friend} isn’t connected right now. The cards are dealt when they’re back.` : `${friend} is ready, and so are you.`) : online ? 'Connecting to the room.' : 'Looking for the other tab.'}</p>
        </FriendCard>
      )
    }
    return (
      <FriendLobby
        view={view}
        rules={table.rules}
        room={link.room}
        friend={friend}
        away={away}
        offline={offline}
        onRules={(rules) => session.setRules(rules)}
        onReady={() => session.ready()}
        onLeave={onExit}
      />
    )
  }

  const { locked, finishing } = table
  const claimWin = () => {
    session.claim()
    // If the room doesn't bear the claim out, the match goes on waiting, and the offer comes back later.
    setWaitedAt(Date.now())
  }
  const waitingLine = (text: string) => <span className="thinking"><i /><i /><i /> {text}</span>
  const playing = session.shared.status === 'playing'
  /** Nobody bids while either player is cut off. */
  const paused = playing && (offline || awayShown)
  const status = paused && locked === null && !finishing ? <span>Paused.</span> : finishing
    ? waitingLine(`Playing your lowest cards. Waiting for ${friend}`)
    : locked !== null
      ? view.rivalSealed ? <span>Both bids are in.</span> : waitingLine(`Waiting for ${friend}`)
      : view.rivalSealed ? <span className="rival-has-bid">{friend} has bid. Choose your card.</span> : undefined

  return (
    <GameTable
      key={view.game}
      match={shown}
      rival={{ name: friend, seat: friend, tag: 'Friend', pillClass: 'friend', clinched: `${friend} has clinched it`, crest: (size, className) => <FriendCrest size={size} className={className} /> }}
      reveal={reveal}
      onSkipReveal={skip}
      busy={paused || locked !== null || finishing || view.phase !== 'bidding'}
      busyLabel={paused && locked === null && !finishing ? 'Paused' : undefined}
      status={status}
      notes={paused && (offline
        ? <SelfOffline friend={friend} resigning={resigning} onExit={onExit} />
        : <FriendAway friend={friend} claimable={claimable} onClaim={claimWin} onWait={() => setWaitedAt(Date.now())} />)}
      sealed={{ mine: locked, rival: view.rivalSealed }}
      onBid={(rank) => session.bid(rank)}
      onFinish={() => session.finish()}
      onLeave={onExit}
      onResign={() => {
        // The match may have ended while the question was open.
        if (session.shared.status !== 'playing') return
        session.resign()
        setResigning(true)
        cancel()
      }}
      settings={settings}
      onSettingsChange={onSettingsChange}
      onRulesClosed={onRulesClosed}
    />
  )
}
