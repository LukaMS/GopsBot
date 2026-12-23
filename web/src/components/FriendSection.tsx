import { useId, useState, type FormEvent } from 'react'
import { newRoomCode, readRoomCode } from '../net/onlineRoom'
import type { Open } from '../net/relayTransport'
import { NameField } from './NameField'

interface FriendSectionProps {
  readonly playerName: string
  readonly onOpen: (room: string, open: Open, name: string) => void
}

/** Home-screen section for a match against a friend (plan P7.4): make a room, or join one by its code. */
export function FriendSection({ playerName, onOpen }: FriendSectionProps) {
  const [name, setName] = useState(playerName)
  const [typed, setTyped] = useState('')
  const [refused, setRefused] = useState(false)
  const codeId = useId()
  const errorId = useId()

  function join(event: FormEvent) {
    event.preventDefault()
    const code = readRoomCode(typed)
    if (code) onOpen(code, 'join', name)
    else setRefused(true)
  }

  return (
    <section className="friend-section" id="friend" aria-labelledby="friend-title">
      <div className="friend-section-copy">
        <p className="eyebrow">Play a friend</p>
        <h2 id="friend-title">Play someone you know.</h2>
        <p>Open a room and send your friend the link. Nobody sees a bid until both are down, and neither of you gets any helpers. No account needed.</p>
      </div>
      <div className="friend-forms">
        <NameField value={name} onChange={setName} />
        <button className="primary-button" type="button" onClick={() => onOpen(newRoomCode(), 'create', name)}>Create a room <span aria-hidden="true">→</span></button>
        <form className="friend-field" onSubmit={join} noValidate>
          <label htmlFor={codeId}>Or join with a code</label>
          <div className="friend-code-entry">
            <input
              id={codeId}
              type="text"
              value={typed}
              placeholder="6 letters and digits"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              aria-invalid={refused}
              aria-describedby={refused ? errorId : undefined}
              onChange={(event) => {
                setTyped(event.target.value)
                setRefused(false)
              }}
            />
            <button className="secondary-button" type="submit">Join</button>
          </div>
          {refused && <p id={errorId} className="friend-code-error" role="alert">That isn’t a room code. It has 6 letters and digits, such as K7MW3P, and never 0, O, 1 or I.</p>}
        </form>
      </div>
    </section>
  )
}
