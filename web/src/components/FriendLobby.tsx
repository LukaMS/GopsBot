import { useState } from 'react'
import { roomUrl } from '../net/onlineRoom'
import type { MatchRules } from '../net/protocol'
import type { LocalView } from '../net/session'
import { CopyLink } from './CopyLink'
import { FriendCrest } from './Crest'
import { FriendCard } from './FriendCard'
import { RulePickers, RuleSummary } from './RulePickers'

interface FriendLobbyProps {
  readonly view: LocalView
  /** The rules to show: for the host, the ones just picked, even before they are in the log. */
  readonly rules: MatchRules
  /** The online room's code; without one, the table is between two tabs. */
  readonly room?: string
  readonly friend: string
  /** The friend took the seat but isn't connected now. */
  readonly away: boolean
  /** This browser has lost the room and is trying to get back. */
  readonly offline: boolean
  readonly onRules: (rules: MatchRules) => void
  readonly onReady: () => void
  readonly onLeave: () => void
}

function SeatCard({ name, role, state, ready }: { readonly name: string; readonly role: string; readonly state: string; readonly ready: boolean }) {
  return (
    <li className={`lobby-seat ${ready ? 'ready' : ''}`}>
      <FriendCrest size={34} />
      <span className="lobby-seat-name"><strong>{name}</strong><small>{role}</small></span>
      <span className="lobby-seat-state">{state}</span>
    </li>
  )
}

/** A friend's room before the deal (plan P7.4): who is here, the rules, and both players' "Ready". */
export function FriendLobby({ view, rules, room, friend, away, offline, onRules, onReady, onLeave }: FriendLobbyProps) {
  /** The rules this player last said "Ready" to, to explain why that no longer counts. */
  const [agreedTo, setAgreedTo] = useState<MatchRules | null>(null)
  const { ready, rival } = view
  const hosting = view.seat === 'host'
  const changed = agreedTo !== null && agreedTo !== view.rules && !ready.me

  let status: string
  if (offline) status = 'You’re offline. Reconnecting automatically.'
  else if (!rival) status = room ? 'Send your friend the link, or read them the code. You can pick the rules while you wait.' : 'Open the second tab to take the other seat. You can pick the rules while you wait.'
  else if (away) status = `${friend} isn’t connected right now.`
  else if (ready.me) status = `You’re ready. Waiting for ${friend}.`
  else if (changed && !(hosting && ready.rival)) status = hosting ? 'You changed the rules, so you both need to press Ready again.' : `${friend} changed the rules. Press Ready again if they suit you.`
  else if (ready.rival) status = `${friend} is ready.`
  else status = hosting ? 'Pick the rules. The match starts when you have both pressed Ready.' : `${friend} picks the rules. The match starts when you have both pressed Ready.`

  return (
    <FriendCard
      compact
      eyebrow={`Play a friend · ${room ? `Room ${room}` : 'Two tabs'}`}
      title={rival ? `${friend} is ${hosting ? 'here' : 'hosting'}.` : 'One seat is free.'}
      action={(
        <>
          {!rival && !room && <a className="primary-button" href={`${window.location.pathname}?friend=local`} target="_blank" rel="noopener">Open the second tab <span aria-hidden="true">↗</span></a>}
          {rival && (
            <button
              className="primary-button"
              type="button"
              disabled={ready.me}
              onClick={() => {
                setAgreedTo(view.rules)
                onReady()
              }}
            >
              {ready.me ? 'Ready ✓' : 'Ready'}
            </button>
          )}
          <button className="secondary-button" type="button" onClick={onLeave}>Leave</button>
        </>
      )}
    >
      <p className="results-copy" role="status">{status}</p>
      {!rival && room && (
        <section className="challenge-share room-invite" aria-label="Invite your friend">
          <p className="room-code"><span>Room code</span> <strong>{room}</strong></p>
          <CopyLink url={roomUrl(window.location.href, room)} label="Room link" shareText="Play me at GOPS:" />
        </section>
      )}
      <ul className="lobby-seats" aria-label="Players">
        <SeatCard name={view.me?.name || 'You'} role="You" state={!rival ? 'Here' : ready.me ? 'Ready' : 'Not ready'} ready={ready.me} />
        {rival
          ? <SeatCard name={friend} role={hosting ? 'Guest' : 'Host'} state={away ? 'Away' : ready.rival ? 'Ready' : 'Not ready'} ready={ready.rival && !away} />
          : <li className="lobby-seat empty"><span className="lobby-seat-name">The other seat is empty</span></li>}
      </ul>
      <section className="lobby-rules" aria-label="Rules">
        {hosting
          ? (
            <RulePickers
              rules={rules}
              onChange={(picked) => {
                const next = { ...rules, ...picked }
                // Picking what is picked already would only take back both players' "Ready".
                if (next.deckSize !== rules.deckSize || next.tieRule !== rules.tieRule || next.prizeOrder !== rules.prizeOrder) onRules(next)
              }}
            />
          )
          : <RuleSummary rules={rules} />}
      </section>
    </FriendCard>
  )
}
