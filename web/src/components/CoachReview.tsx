import type { ReactNode } from 'react'
import { bidErrors, GRADE_LABELS, gradeCounts, missedReads, readPattern, type Grade, type RoundReview } from '../game/review'
import { explainBid, explainRead, patternText } from '../game/reviewText'
import { useRankLabel } from './cardLabels'
import type { MatchReview } from './useMatchReview'

const SHOWN_GRADES: readonly Grade[] = ['good', 'inaccuracy', 'mistake', 'blunder']

interface CoachReviewProps {
  readonly review: MatchReview
  readonly rivalName: string
  /** The friend whose bids are reviewed; without one they are the player's. */
  readonly bidder?: string
  /** The rival changes how it bids as it reads the player, so its card couldn't have been guessed from its earlier bids. */
  readonly adapts?: boolean
  /** Shown under the heading, such as the choice of whose bids to review. */
  readonly children?: ReactNode
}

/** The results page's review: a button, then how many bids were good, each one that wasn't, and what the bids gave away. */
export function CoachReview({ review, rivalName, bidder, adapts = false, children }: CoachReviewProps) {
  const { state, start } = review
  const whose = bidder ? `${bidder}’s` : 'your'
  return (
    <section className="coach-review" aria-labelledby="coach-review-title">
      <h2 id="coach-review-title">Coach’s review</h2>
      {children}
      {state.status === 'idle' && (
        <div className="coach-review-start">
          <p>See which of {whose} bids were good, and what would have been better.</p>
          <button className="secondary-button" type="button" onClick={start}>Review {bidder ? whose : 'my'} bids</button>
        </div>
      )}
      {state.status === 'running' && (
        <div className="coach-review-progress" role="status">
          <span>Checking {whose} bids… {state.done} of {state.total}</span>
          <progress max={Math.max(1, state.total)} value={state.done} aria-label="Review progress" />
        </div>
      )}
      {state.status === 'error' && (
        <div className="coach-review-start" role="alert">
          <p>The review couldn’t finish. Check your connection and try again.</p>
          <button className="secondary-button" type="button" onClick={start}>Try again</button>
        </div>
      )}
      {state.status === 'done' && <ReviewSummary reviews={state.reviews} rivalName={rivalName} bidder={bidder} adapts={adapts} />}
    </section>
  )
}

function verdict(good: number, graded: number, bidder?: string): string {
  const whose = bidder ? `${bidder}’s` : 'your'
  if (graded === 0) return 'The match was decided before there was a bid to review.'
  if (good === graded) return graded === 1 ? `${bidder ? whose : 'Your'} one bid that counted was good.` : `All ${graded} of ${whose} bids were good.`
  return `${good === 0 ? 'None' : good} of ${whose} ${graded} bids ${good === 1 ? 'was' : 'were'} good.`
}

function ReviewSummary({ reviews, rivalName, bidder, adapts }: { readonly reviews: readonly RoundReview[]; readonly rivalName: string; readonly bidder?: string; readonly adapts: boolean }) {
  const label = useRankLabel()
  const counts = gradeCounts(reviews)
  const graded = SHOWN_GRADES.reduce((total, grade) => total + counts[grade], 0)
  const errors = bidErrors(reviews)
  const reads = adapts ? [] : missedReads(reviews)
  const pattern = readPattern(reviews)
  const note = pattern && patternText(pattern, bidder)
  const opponent = bidder ? 'you' : rivalName
  return (
    <>
      <p className="coach-review-verdict">{verdict(counts.good, graded, bidder)}</p>
      {graded > 0 && (
        <ul className="grade-counts" aria-label={`${bidder ? `${bidder}’s` : 'Your'} bids by grade`}>
          {SHOWN_GRADES.map((grade) => (
            <li key={grade} className={`grade-${grade}`}><strong>{counts[grade]}</strong><span>{GRADE_LABELS[grade]}</span></li>
          ))}
        </ul>
      )}
      {errors.length > 0 && (
        <ol className="mistake-list" aria-label="Bids that could have been better">
          {errors.map((review) => (
            <li key={review.round} className={`grade-${review.grade}`}>
              <strong>Round {review.round} · {GRADE_LABELS[review.grade]}</strong>
              <span>{explainBid(review, bidder ? null : rivalName, label, bidder)}</span>
            </li>
          ))}
        </ol>
      )}
      {reads.length > 0 && (
        <div className="coach-read">
          <h3>{bidder ? 'Where they could have guessed your card' : `Where you could have guessed ${rivalName}’s card`}</h3>
          <ol>
            {reads.map((review) => <li key={review.round}><strong>Round {review.round}.</strong> {explainRead(review, bidder ? null : rivalName, label, bidder)}</li>)}
          </ol>
        </div>
      )}
      {note && <div className="coach-read coach-pattern"><h3>{note.headline}</h3><p>{note.detail}</p></div>}
      {graded > 0 && (
        <p className="coach-review-note">
          A bid counts as an error only if another card was clearly better both against perfect play and against what {opponent} had shown so far.
          {counts.decided > 0 ? ' Bids after the match was decided, and the last card, aren’t graded.' : ' The last card isn’t graded.'}
        </p>
      )}
    </>
  )
}

/** The grade of one round for the round-by-round table, with the better card when there was one. */
export function GradeCell({ review }: { readonly review: RoundReview | undefined }) {
  const label = useRankLabel()
  if (!review) return <td />
  return (
    <td className={`grade grade-${review.grade}`}>
      {GRADE_LABELS[review.grade]}
      {review.error && <small>{label(review.error.better)} was better</small>}
    </td>
  )
}
