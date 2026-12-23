import { useState, useSyncExternalStore } from 'react'
import { applyUpdate, onUpdateReady, updateReady } from '../offline'

/** Offers a reload when a new version is waiting. Only the home page shows it, where nothing is lost. */
export function UpdateNotice() {
  const ready = useSyncExternalStore(onUpdateReady, updateReady)
  const [later, setLater] = useState(false)
  if (!ready || later) return null
  return (
    <aside className="update-notice" role="status" aria-label="Update">
      <p>A new version is ready.</p>
      <button type="button" onClick={() => setLater(true)}>Later</button>
      <button className="update-now" type="button" onClick={applyUpdate}>Reload</button>
    </aside>
  )
}
