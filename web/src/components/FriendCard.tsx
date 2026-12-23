import type { ReactNode } from 'react'
import { FriendCrest } from './Crest'

interface FriendCardProps {
  readonly eyebrow: string
  readonly title: string
  readonly children?: ReactNode
  readonly action: ReactNode
  /** What there is to read below the buttons, such as the match looked back on. */
  readonly details?: ReactNode
  /** For a card with a lot on it: no crest, and less room around everything. */
  readonly compact?: boolean
}

/** The card shown when there is no friend's table to show: before the deal, after the match, or when it can't go on. */
export function FriendCard({ eyebrow, title, children, action, details, compact = false }: FriendCardProps) {
  return (
    <main className="results-page">
      <div className={`results-card ${compact ? 'compact' : ''}`.trim()}>
        {!compact && <FriendCrest size={64} className="results-crest" />}
        <p className="eyebrow">{eyebrow}</p>
        <h1 className="friend-title">{title}</h1>
        {children}
        <div className="results-actions">{action}</div>
        {details}
      </div>
    </main>
  )
}
