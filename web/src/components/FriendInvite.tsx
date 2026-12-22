import { useState, type FormEvent } from 'react'
import { roomProblem } from '../net/onlineRoom'
import { FriendCard } from './FriendCard'
import { NameField } from './NameField'

interface FriendInviteProps {
  /** The code from the link, which may be mistyped. */
  readonly room: string
  readonly playerName: string
  readonly onJoin: (name: string) => void
  readonly onDismiss: () => void
}

/** What a `?room=CODE` link opens (plan P7.4). It takes no seat until the player says so. */
export function FriendInvite({ room, playerName, onJoin, onDismiss }: FriendInviteProps) {
  const [name, setName] = useState(playerName)
  const problem = roomProblem(room)
  if (problem) {
    return (
      <FriendCard eyebrow="Play a friend" title={problem.title} action={<button className="primary-button" type="button" onClick={onDismiss}>Back to home</button>}>
        <p className="results-copy" role="alert">{problem.message}</p>
      </FriendCard>
    )
  }
  const join = (event: FormEvent) => {
    event.preventDefault()
    onJoin(name)
  }
  return (
    <FriendCard
      eyebrow={`Play a friend · Room ${room}`}
      title="A seat is waiting for you."
      action={(
        <>
          <button className="primary-button" type="submit" form="friend-invite">Join the room <span>→</span></button>
          <button className="secondary-button" type="button" onClick={onDismiss}>Not now</button>
        </>
      )}
    >
      <p className="results-copy">A friend invited you to a match of GOPS. It starts once you have both agreed to the rules.</p>
      <form id="friend-invite" className="invite-form" onSubmit={join}><NameField value={name} onChange={setName} /></form>
    </FriendCard>
  )
}
