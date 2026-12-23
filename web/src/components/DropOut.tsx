interface FriendAwayProps {
  readonly friend: string
  /** They have been gone long enough for the player to take the win. */
  readonly claimable: boolean
  readonly onClaim: () => void
  readonly onWait: () => void
}

/** Above the hand while the friend is gone (plan P7.5). */
export function FriendAway({ friend, claimable, onClaim, onWait }: FriendAwayProps) {
  return (
    <aside className="coach drop-out" aria-label="Connection">
      <p role="alert">
        <strong>{friend} disconnected.</strong>{' '}
        {claimable ? 'They have been gone for two minutes. You can claim the win, or keep waiting.' : 'The match is paused until they’re back.'}
      </p>
      {claimable && (
        <div>
          <button type="button" onClick={onClaim}>Claim the win</button>
          <button type="button" onClick={onWait}>Keep waiting</button>
        </div>
      )}
    </aside>
  )
}

interface SelfOfflineProps {
  readonly friend: string
  /** The player resigned, but that hasn't reached the room. */
  readonly resigning: boolean
  readonly onExit: () => void
}

/** Above the hand while this browser has no connection to the room (plan P7.5). */
export function SelfOffline({ friend, resigning, onExit }: SelfOfflineProps) {
  return (
    <aside className="coach drop-out" aria-label="Connection">
      <p role="alert">
        <strong>You’re offline.</strong>{' '}
        {resigning ? `You resigned, and ${friend} will hear of it when the connection is back.` : 'Reconnecting automatically. Your match is saved, and you can play the other rivals offline.'}
      </p>
      <div><button type="button" onClick={onExit}>Back to home</button></div>
    </aside>
  )
}
