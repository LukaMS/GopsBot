import { personaFor } from '../game/personas'
import type { SavedFriendMatch, SavedMatch } from '../game/storage'
import { ConfirmDialog } from './ConfirmDialog'

/** Asked before a new match takes the place of a saved one. */
export function ReplaceMatch({ saved, onReplace, onResume, onCancel }: { readonly saved: SavedMatch; readonly onReplace: () => void; readonly onResume: () => void; readonly onCancel: () => void }) {
  const { state, difficulty } = saved
  return (
    <ConfirmDialog title="Start a new match?" confirmLabel="Resign and start" secondary={{ label: 'Resume instead', onClick: onResume }} onConfirm={onReplace} onCancel={onCancel} tone="danger">
      <p>Your match against {personaFor(difficulty).name} is in round {state.round}, at {state.humanScore}–{state.botScore}. Starting a new one resigns it{state.history.length > 0 ? ', and it counts as a loss' : ''}.</p>
    </ConfirmDialog>
  )
}

export function ResignMatch({ saved, onResign, onCancel }: { readonly saved: SavedMatch; readonly onResign: () => void; readonly onCancel: () => void }) {
  return (
    <ConfirmDialog title="Resign this match?" confirmLabel="Resign" cancelLabel="Keep the match" onConfirm={onResign} onCancel={onCancel} tone="danger">
      <p>{saved.state.history.length > 0 ? 'It counts as a loss in your record.' : 'No round has been played, so nothing is recorded.'}</p>
    </ConfirmDialog>
  )
}

export function EraseData({ onErase, onCancel }: { readonly onErase: () => void; readonly onCancel: () => void }) {
  return (
    <ConfirmDialog title="Erase all data?" confirmLabel="Erase everything" onConfirm={onErase} onCancel={onCancel} tone="danger">
      <p>This erases your record, your settings and any match in progress from this browser. It can’t be undone.</p>
    </ConfirmDialog>
  )
}

/** One friend's match at a time: another room would leave this one's friend waiting. */
export function FriendStillWaiting({ saved, onRejoin, onCancel }: { readonly saved: SavedFriendMatch; readonly onRejoin: () => void; readonly onCancel: () => void }) {
  return (
    <ConfirmDialog title="You’re still in a match." confirmLabel="Rejoin match" cancelLabel="Not now" onConfirm={onRejoin} onCancel={onCancel}>
      <p>Your match with {saved.friend || 'your friend'} in room {saved.room} isn’t over. Finish it or resign before you open another room.</p>
    </ConfirmDialog>
  )
}
