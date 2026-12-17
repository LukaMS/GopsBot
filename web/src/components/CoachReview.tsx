import type { Rank } from '../game/engine'
import { costliestBids, gradeCounts, GRADE_LABELS, perfectGradeCounts, type Grade, type RoundReview } from '../game/review'
import { explainBid } from '../game/reviewText'
import { useRankLabel } from './cardLabels'
import type { MatchReview } from './useMatchReview'

const SHOWN_GRADES: readonly Grade[] = ['best', 'good', 'inaccuracy', 'missed', 'mistake', 'blunder']
const ERRORS: readonly Grade[] = ['inaccuracy', 'mistake', 'blunder']
/** Against perfect play nothing is a missed chance. */
const PERFECT_GRADES: readonly Grade[] = ['best', 'good', 'inaccuracy', 'mistake', 'blunder']

function BidText({ review, rivalName }: { readonly review: RoundReview; readonly rivalName: string }) {
  const label = useRankLabel()
  return <span>{explainBid(review, rivalName, label)}</span>
}

/** The results page's review: a button, then the grade counts and the bids that cost the most. */
export function CoachReview({ review, rivalName }: { readonly review: MatchReview; readonly rivalName: string }) {
  const { state, start } = review
  return (
    <section className="coach-review" aria-labelledby="coach-review-title">
      <h2 id="coach-review-title">Coach’s review</h2>
      {state.status === 'idle' && (
        <div className="coach-review-start">
          <p>The coach replays {rivalName}’s side of the match and grades each of your bids against what {rivalName} was actually bidding, with the grade against perfect play beside it.</p>
          <button className="secondary-button" type="button" onClick={start}>Review my bids</button>
        </div>
      )}
      {state.status === 'running' && (
        <div className="coach-review-progress" role="status">
          <span>{state.stage === 'rival' ? `Replaying ${rivalName}’s bids…` : `Reviewing your bids… ${state.done} of ${state.total}`}</span>
          <progress max={Math.max(1, state.total)} value={state.done} aria-label="Review progress" />
        </div>
      )}
      {state.status === 'error' && (
        <div className="coach-review-start" role="alert">
          <p>The review couldn’t finish: {state.message}</p>
          <button className="secondary-button" type="button" onClick={start}>Try again</button>
        </div>
      )}
      {state.status === 'done' && <ReviewSummary reviews={state.reviews} rivalName={rivalName} />}
    </section>
  )
}

function countList(counts: Record<Grade, number>, grades: readonly Grade[]): string {
  return grades.filter((grade) => counts[grade] > 0).map((grade) => `${counts[grade]} ${GRADE_LABELS[grade]}`).join(', ')
}

function ReviewSummary({ reviews, rivalName }: { readonly reviews: readonly RoundReview[]; readonly rivalName: string }) {
  const counts = gradeCounts(reviews)
  const costly = costliestBids(reviews)
  const graded = SHOWN_GRADES.reduce((total, grade) => total + counts[grade], 0)
  const ungraded = reviews.length - graded
  const againstRival = reviews.some((review) => review.versus === 'rival')
  const grades = againstRival ? SHOWN_GRADES : PERFECT_GRADES
  return (
    <>
      <ul className={`grade-counts${againstRival ? ' with-missed' : ''}`} aria-label="Your bids by grade">
        {grades.map((grade) => (
          <li key={grade} className={`grade-${grade}`}><strong>{counts[grade]}</strong><span>{GRADE_LABELS[grade]}</span></li>
        ))}
      </ul>
      <p className="coach-review-note">
        {graded} {graded === 1 ? 'bid' : 'bids'} graded{againstRival ? ` against the bids ${rivalName} was making` : ' against perfect play'}
        {ungraded > 0 && `; ${ungraded} not graded (${[counts.decided > 0 && 'after the result was settled', counts.forced > 0 && 'the last card'].filter(Boolean).join(', ')})`}.
      </p>
      {againstRival && graded > 0 && (
        <p className="coach-review-note coach-review-perfect">
          <strong>Against perfect play:</strong> {countList(perfectGradeCounts(reviews), PERFECT_GRADES)}. A missed chance is a bid that was sound there but left a Mistake’s worth or more on the table against {rivalName}.
        </p>
      )}
      {costly.length === 0 ? (
        <p className="coach-review-clean">Nothing to flag: every graded bid was Best or Good{againstRival ? ` against ${rivalName}` : ''}.</p>
      ) : (
        <ol className="mistake-list" aria-label="Bids that cost the most">
          {costly.map((review) => (
            <li key={review.round} className={`grade-${review.grade}`}>
              <strong>Round {review.round} · {GRADE_LABELS[review.grade]}</strong>
              <BidText review={review} rivalName={rivalName} />
            </li>
          ))}
        </ol>
      )}
    </>
  )
}

/**
 * The grade of one round for the round-by-round table, with the better bids when the bid missed.
 * When perfect play would call the bid an error of another size (a Best bid it would punish, say),
 * that grade is shown underneath.
 */
export function GradeCell({ review }: { readonly review: RoundReview | undefined }) {
  const label = useRankLabel()
  if (!review) return <td />
  const better = review.better.length > 0 && review.grade !== 'good' ? ` (${review.better.map((rank: Rank) => label(rank)).join('/')})` : ''
  const differs = review.versus === 'rival' && review.perfectGrade !== review.grade && ERRORS.includes(review.perfectGrade)
  return (
    <td className={`grade grade-${review.grade}`}>
      {GRADE_LABELS[review.grade]}{better}
      {differs && <small className={`grade-${review.perfectGrade}`}>Perfect play: {GRADE_LABELS[review.perfectGrade]}</small>}
    </td>
  )
}
