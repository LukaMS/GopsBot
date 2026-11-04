import type { Rank } from '../game/engine'
import { useRankLabel } from './cardLabels'

export type Suit = 'diamond' | 'spade' | 'club'

const SUITS: Record<Suit, { symbol: string; name: string }> = {
  diamond: { symbol: '♦', name: 'diamonds' },
  spade: { symbol: '♠', name: 'spades' },
  club: { symbol: '♣', name: 'clubs' },
}

interface PlayingCardProps {
  readonly rank: Rank
  readonly suit: Suit
  readonly selected?: boolean
  readonly disabled?: boolean
  readonly onClick?: () => void
  readonly compact?: boolean
  readonly className?: string
}

export function PlayingCard({ rank, suit, selected = false, disabled = false, onClick, compact = false, className = '' }: PlayingCardProps) {
  const { symbol, name } = SUITS[suit]
  const rankLabel = useRankLabel()
  const label = `${rankLabel(rank)} of ${name}`
  const classes = ['playing-card', suit, selected && 'selected', compact && 'compact', className].filter(Boolean).join(' ')
  const content = (
    <>
      <span className="card-corner">{rankLabel(rank)}</span>
      <span className="card-suit" aria-hidden="true">{symbol}</span>
      <span className="sr-only">{label}</span>
    </>
  )
  if (onClick) {
    return (
      <button
        type="button"
        className={classes}
        aria-label={`Bid ${label}${selected ? ', selected' : ''}`}
        aria-pressed={selected}
        disabled={disabled}
        onClick={onClick}
        data-rank={rank}
      >
        {content}
      </button>
    )
  }
  return <div className={classes}>{content}</div>
}
