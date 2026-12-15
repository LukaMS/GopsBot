import type { Rank } from '../game/engine'
import { biggestMistakes, gradeCounts, GRADE_LABELS, type Grade, type RoundReview } from '../game/review'
import { useRankLabel } from './cardLabels'
import type { MatchReview } from './useMatchReview'

const SHOWN_GRADES: readonly Grade[] = ['best', 'good', 'inaccuracy', 'mistake', 'blunder']

function percent(loss: number): string {
  const points = loss * 100
  return points < 1 ? 'under 1%' : `about ${Math.round(points)}%`
}

function listCards(cards: readonly string[]): string {
  if (cards.length <= 1) return cards.join('')
  return `${cards.slice(0, -1).join(', ')} or ${cards[cards.length - 1]}`
}

function MistakeText({ review }: { readonly review: RoundReview }) {
  const label = useRankLabel()
  const better = listCards(review.better.map(label))
  const prize = review.pot > review.prize ? `the ${label(review.prize)} prize (a pot of ${review.pot})` : `the ${label(review.prize)} prize`
  const lead = review.direction === 'low' ? 'Too low: ' : review.direction === 'high' ? 'Too high: ' : ''
  return (
    <span>
      You bid {label(review.bid)} on {prize}, giving away {percent(review.loss)} of your win chance. {lead}best play bids {better} here.
    </span>
  )
}

/** The results page's review: a button, then the grade counts and the biggest mistakes. */
export function CoachReview({ review, coachName }: { readonly review: MatchReview; readonly coachName: string }) {
  const { state, start } = review
  return (
    <section className="coach-review" aria-labelledby="coach-review-title">
      <h2 id="coach-review-title">Coach’s review</h2>
      {state.status === 'idle' && (
        <div className="coach-review-start">
          <p>{coachName}’s search grades each of your bids against best play and picks out your biggest mistakes.</p>
          <button className="secondary-button" type="button" onClick={start}>Review my bids</button>
        </div>
      )}
      {state.status === 'running' && (
        <div className="coach-review-progress" role="status">
          <span>Reviewing your bids… {state.done} of {state.total}</span>
          <progress max={Math.max(1, state.total)} value={state.done} aria-label="Review progress" />
        </div>
      )}
      {state.status === 'error' && (
        <div className="coach-review-start" role="alert">
          <p>The review couldn’t finish: {state.message}</p>
          <button className="secondary-button" type="button" onClick={start}>Try again</button>
        </div>
      )}
      {state.status === 'done' && <ReviewSummary reviews={state.reviews} />}
    </section>
  )
}

function ReviewSummary({ reviews }: { readonly reviews: readonly RoundReview[] }) {
  const counts = gradeCounts(reviews)
  const mistakes = biggestMistakes(reviews)
  const graded = SHOWN_GRADES.reduce((total, grade) => total + counts[grade], 0)
  const ungraded = reviews.length - graded
  return (
    <>
      <ul className="grade-counts" aria-label="Your bids by grade">
        {SHOWN_GRADES.map((grade) => (
          <li key={grade} className={`grade-${grade}`}><strong>{counts[grade]}</strong><span>{GRADE_LABELS[grade]}</span></li>
        ))}
      </ul>
      <p className="coach-review-note">
        {graded} {graded === 1 ? 'bid' : 'bids'} graded
        {ungraded > 0 && `; ${ungraded} not graded (${[counts.decided > 0 && 'after the result was settled', counts.forced > 0 && 'the last card'].filter(Boolean).join(', ')})`}.
      </p>
      {mistakes.length === 0 ? (
        <p className="coach-review-clean">No real mistakes: every graded bid was within 2% of best play.</p>
      ) : (
        <ol className="mistake-list" aria-label="Biggest mistakes">
          {mistakes.map((review) => (
            <li key={review.round} className={`grade-${review.grade}`}>
              <strong>Round {review.round} · {GRADE_LABELS[review.grade]}</strong>
              <MistakeText review={review} />
            </li>
          ))}
        </ol>
      )}
    </>
  )
}

/** The grade of one round for the round-by-round table, with best play's bids when the bid missed. */
export function GradeCell({ review }: { readonly review: RoundReview | undefined }) {
  const label = useRankLabel()
  if (!review) return <td />
  const better = review.better.length > 0 && review.grade !== 'good' ? ` (${review.better.map((rank: Rank) => label(rank)).join('/')})` : ''
  return <td className={`grade grade-${review.grade}`}>{GRADE_LABELS[review.grade]}{better}</td>
}
