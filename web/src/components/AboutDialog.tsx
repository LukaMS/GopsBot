import { useId, useRef } from 'react'
import { useDialog } from './useDialog'

const PROJECT = 'https://github.com/LukaMS/GopsBot'

export function AboutDialog({ onClose }: { readonly onClose: () => void }) {
  const dialogRef = useRef<HTMLElement | null>(null)
  const titleId = useId()
  useDialog(dialogRef, onClose)
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section ref={dialogRef} className="settings-modal about-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header>
          <h2 id={titleId}>About and privacy</h2>
          <button className="icon-button modal-close" type="button" onClick={onClose} aria-label="Close">×</button>
        </header>
        <p>GOPS is the Game of Pure Strategy: a card game for two in which both players hold the same cards, so only the bidding decides.</p>
        <h3>On this device</h3>
        <p>Your record, your settings and any match in progress are saved in this browser and nowhere else. There are no accounts, cookies, ads or trackers. “Erase all data”, under your record, removes everything.</p>
        <h3>Against a rival</h3>
        <p>The rivals run in your browser, and none of your bids leave it. The game itself is downloaded from GitHub Pages, which sees your IP address, as any website does.</p>
        <h3>Against a friend</h3>
        <p>Your name and your bids travel to your friend through a relay hosted by Cloudflare. Each bid is sealed until you have both made one. The relay deletes a room once nobody has used it for a day.</p>
        <ul className="about-links">
          <li><a href={PROJECT} target="_blank" rel="noreferrer">Source code</a></li>
          <li><a href={`${PROJECT}/issues`} target="_blank" rel="noreferrer">Report a problem</a></li>
          <li><a href={`${import.meta.env.BASE_URL}licenses.txt`} target="_blank" rel="noreferrer">Licences</a></li>
        </ul>
        <div className="settings-actions about-actions">
          <span>Version {__APP_VERSION__}</span>
          <button className="primary-button" type="button" onClick={onClose}>Done</button>
        </div>
      </section>
    </div>
  )
}
