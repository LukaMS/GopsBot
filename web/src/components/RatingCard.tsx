import { personaFor } from '../game/personas'
import { MIN_RATED_MATCHES, TIER_LADDER, type Rating } from '../game/rating'

const SCALE_MIN = 0
const SCALE_MAX = 780

function place(elo: number): string {
  const share = (Math.min(SCALE_MAX, Math.max(SCALE_MIN, elo)) - SCALE_MIN) / (SCALE_MAX - SCALE_MIN)
  return `${(share * 100).toFixed(1)}%`
}

/** Your estimated strength against the four tiers, from the saved results (plan 6.2). */
export function RatingCard({ rating, matches }: { rating: Rating | null; matches: number }) {
  if (!rating) {
    const needed = MIN_RATED_MATCHES - matches
    return (
      <div className="rating-card">
        <p className="record-label">Your rating</p>
        <p className="record-value">Not enough matches yet</p>
        <p className="record-note">Play {needed} more {needed === 1 ? 'match' : 'matches'} against any rival and your level appears here.</p>
      </div>
    )
  }
  const level = personaFor(rating.level)
  return (
    <div className="rating-card" data-testid="rating">
      <p className="record-label">Your rating</p>
      <p className="record-value rating-headline">
        <span className="rating-number">{rating.elo}</span>
        <span>You play at about {level.tier} level</span>
      </p>
      <div className="rating-ladder" aria-hidden="true">
        <span className="rating-band" style={{ left: place(rating.low), width: `calc(${place(rating.high)} - ${place(rating.low)})` }} />
        <span className="rating-marker" style={{ left: place(rating.elo) }} />
        {TIER_LADDER.map((point) => (
          <span key={point.tier} className="rating-tick" style={{ left: place(point.elo) }}>
            <i />
            <b>{personaFor(point.tier).name}</b>
          </span>
        ))}
      </div>
      <p className="record-note">
        Likely between {rating.low} and {rating.high}, from your last {rating.matches} {rating.matches === 1 ? 'match' : 'matches'}.
        Pip, Juno, Mara and Sable sit at {TIER_LADDER.map((point) => point.elo).join(', ')}; a random bidder is 0.
      </p>
    </div>
  )
}
