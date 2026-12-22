import { useEffect, useEffectEvent, useState } from 'react'
import { applyBidPair, type MatchState, type Rank } from '../game/engine'
import { discardedPoints } from '../game/table'
import type { Settings } from '../game/storage'
import { FriendSession } from '../net/friendSession'
import { SeatProblem, type FriendLink, type TakeSeat } from '../net/localRoom'
import { endedProblem } from '../net/onlineRoom'
import type { MatchRules, Seat } from '../net/protocol'
import type { FaultCode, LocalView } from '../net/session'
import type { RoomEnd } from '../net/transport'
import { FriendCrest } from './Crest'
import { FriendCard } from './FriendCard'
import { FriendLobby } from './FriendLobby'
import { GameTable } from './GameTable'
import { useReveal } from './useReveal'

/** What the session last reported. */
interface Table {
  readonly view: LocalView
  readonly rules: MatchRules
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

/**
 * A room with a friend: the lobby, the match and its rematches (plans 7.2 and P7.4). The session
 * holds the truth and may run ahead of the screen: `shown` follows it one round at a time, each
 * through the same reveal as a bot's match. Nothing here is saved, so the bot's saved match and
 * record are never touched.
 */
export function FriendMatch({ link, takeSeat, settings, onSettingsChange, onRulesClosed, onExit }: FriendMatchProps) {
  const { reveal, play, skip, cancel, sound } = useReveal(settings)
  const [session, setSession] = useState<FriendSession | null>(null)
  const [table, setTable] = useState<Table | null>(null)
  const [shown, setShown] = useState<MatchState | null>(null)
  /** The session has ended and its last round has been shown. */
  const [over, setOver] = useState(false)
  /** Both asked for a rematch, and its deal is on the way. */
  const [redealing, setRedealing] = useState(false)
  const [away, setAway] = useState(false)
  /** Why the room closed after the match, if it did; there can be no rematch then. */
  const [roomEnd, setRoomEnd] = useState<RoomEnd | null>(null)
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
    /** Which of the room's matches the screen is on; `null` until the log so far has arrived. */
    let game: number | null = null

    const show = (match: MatchState) => {
      onScreen = match
      setShown(match)
      setRedealing(false)
    }

    /** Puts the session's news on the screen. */
    function update(current: FriendSession) {
      if (game === null) return
      const { view } = current
      setTable({ view, rules: current.rules, locked: current.lockedBid, finishing: current.finishing })
      if (view.game > game) {
        // Both pressed "Rematch", which is a yes to the same rules, so nobody is asked again.
        game = view.game
        onScreen = null
        setShown(null)
        setOver(false)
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
          if (left) return
          // A match that is over keeps its result on the screen.
          if (current.shared.status === 'finished' || current.shared.status === 'fault') {
            setRoomEnd(reason)
            return
          }
          cancelReveal()
          setProblem(endedProblem(reason))
        })
        current.subscribe(() => update(current))
        taken.transport.onPresence(({ online: connected }) => setAway(!connected))
        setSession(current)
        // A player who comes back to a room gets its log first, and goes straight to where it is now.
        await taken.transport.ready
        if (left) return
        game = current.view.game
        // The host's hello has gone out, and the rules must follow it. A host who came back keeps the room's.
        if (taken.seat === 'host' && !current.rulesChosen) current.setRules(hostRules())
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

  if (over && session && view?.outcome && view.match) {
    const { result, by } = view.outcome
    const { match, rematch } = view
    const discarded = discardedPoints(match.history)
    return (
      <FriendCard
        eyebrow={`Friend match · ${rulesLine(view.rules)}`}
        title={result === 'draw' ? 'An even table.' : result === 'win' ? 'You take it.' : `${friend} takes it.`}
        action={(
          <>
            {!roomEnd && <button className="primary-button" type="button" disabled={rematch.me} onClick={() => session.rematch()}>Rematch <span aria-hidden="true">↻</span></button>}
            <button className="secondary-button" type="button" onClick={onExit}>Leave</button>
          </>
        )}
      >
        {by === 'resign' && <p className="results-copy">{result === 'win' ? friend : 'You'} resigned in round {match.round}.</p>}
        <div className="final-score">
          <div><span>You</span><strong>{match.humanScore}</strong></div>
          <span>—</span>
          <div><span className="seat-name">{friend}</span><strong>{match.botScore}</strong></div>
        </div>
        {match.phase === 'complete' && match.carriedPot > 0 && <p className="unclaimed-note">{match.carriedPot} points remained unclaimed after the final tie.</p>}
        {discarded > 0 && <p className="unclaimed-note">Ties discarded {discarded} {discarded === 1 ? 'point' : 'points'}.</p>}
        <p className="rematch-status" role="status">
          {roomEnd ? `No rematch in this room. ${endedProblem(roomEnd).message}`
            : away ? `${friend} isn’t connected right now.`
              : rematch.me ? `Waiting for ${friend} to accept the rematch.`
                : rematch.rival ? `${friend} wants a rematch.`
                  : 'A rematch keeps the same rules.'}
        </p>
        <p className="results-rival">Friend matches don’t count in your record against the bots.</p>
      </FriendCard>
    )
  }

  if (!shown || !table || !session || !view) {
    const eyebrow = `Play a friend · ${online ? `Room ${link.room}` : 'Two tabs'}`
    if (!table || !session || !view || redealing || (view.ready.me && view.ready.rival)) {
      return (
        <FriendCard eyebrow={eyebrow} title={view ? 'Dealing the cards…' : 'Taking a seat…'} action={<button className="secondary-button" type="button" onClick={onExit}>Leave</button>}>
          <p className="results-copy" role="status">{view ? `${friend} is ready, and so are you.` : online ? 'Connecting to the room.' : 'Looking for the other tab.'}</p>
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
        onRules={(rules) => session.setRules(rules)}
        onReady={() => session.ready()}
        onLeave={onExit}
      />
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
      key={view.game}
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
