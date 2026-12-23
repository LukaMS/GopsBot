import type { ReactNode } from 'react'
import type { Rank } from '../game/engine'
import type { PlayerRead } from '../game/readability'
import { choiceCounts, costliestBids, GRADE_LABELS, isFlatBest, perfectGradeCounts, type Grade, type RoundReview } from '../game/review'
import { choiceText, explainBid, readabilityText } from '../game/reviewText'
import { useRankLabel } from './cardLabels'
import type { MatchReview } from './useMatchReview'

const SHOWN_GRADES: readonly Grade[] = ['best', 'good', 'inaccuracy', 'missed', 'mistake', 'blunder']
const ERRORS: readonly Grade[] = ['inaccuracy', 'mistake', 'blunder']
/** Against perfect play nothing is a missed chance. */
const PERFECT_GRADES: readonly Grade[] = ['best', 'good', 'inaccuracy', 'mistake', 'blunder']

function BidText({ review, rivalName, bidder }: { readonly review: RoundReview; readonly rivalName: string; readonly bidder?: string }) {
  const label = useRankLabel()
  return <span>{explainBid(review, rivalName, label, bidder)}</span>
}

interface CoachReviewProps {
  readonly review: MatchReview
  readonly rivalName: string
  readonly perfect?: boolean
  readonly bidder?: string
  /** Shown under the heading, such as the choice of whose bids to review. */
  readonly children?: ReactNode
}

/**
 * The results page's review: a button, then the grade counts over the rounds with a real choice, the
 * bids that cost the most and, against a rival that keeps a model of the player, how readable the
 * player was. A friend has no known mix, so with `perfect` the bids are graded against perfect play,
 * and `bidder` names the friend when it is their bids that are reviewed (plan P7.6).
 */
export function CoachReview({ review, rivalName, perfect = false, bidder, children }: CoachReviewProps) {
  const { state, start } = review
  const whose = bidder ? `${bidder}’s` : 'your'
  return (
    <section className="coach-review" aria-labelledby="coach-review-title">
      <h2 id="coach-review-title">Coach’s review</h2>
      {children}
      {state.status === 'idle' && (
        <div className="coach-review-start">
          <p>
            {perfect
              ? `The coach grades each of ${whose} bids against perfect play, not against what the other player was likely to bid: nobody knows that about a person.`
              : `The coach replays ${rivalName}’s side of the match and grades each of your bids against what ${rivalName} was actually bidding, with the grade against perfect play beside it.`}
          </p>
          <button className="secondary-button" type="button" onClick={start}>Review {bidder ? whose : 'my'} bids</button>
        </div>
      )}
      {state.status === 'running' && (
        <div className="coach-review-progress" role="status">
          <span>{state.stage === 'rival' ? `Replaying ${rivalName}’s bids…` : `Reviewing ${whose} bids… ${state.done} of ${state.total}`}</span>
          <progress max={Math.max(1, state.total)} value={state.done} aria-label="Review progress" />
        </div>
      )}
      {state.status === 'error' && (
        <div className="coach-review-start" role="alert">
          <p>The review couldn’t finish: {state.message}</p>
          <button className="secondary-button" type="button" onClick={start}>Try again</button>
        </div>
      )}
      {state.status === 'done' && <ReviewSummary reviews={state.reviews} rivalName={rivalName} bidder={bidder} />}
      {state.status === 'done' && state.read && <Readability read={state.read} rivalName={rivalName} />}
    </section>
  )
}

function countList(counts: Record<Grade, number>, grades: readonly Grade[]): string {
  return grades.filter((grade) => counts[grade] > 0).map((grade) => `${counts[grade]} ${GRADE_LABELS[grade]}`).join(', ')
}

/** What the rival's model made of the player (plan 6.15). */
function Readability({ read, rivalName }: { readonly read: PlayerRead; readonly rivalName: string }) {
  const { headline, detail } = readabilityText(read, rivalName)
  return (
    <div className="coach-read" data-read={read.kind ?? 'none'}>
      <h3>How readable you were</h3>
      <p><strong>{headline}</strong></p>
      <p>{detail}</p>
    </div>
  )
}

function ReviewSummary({ reviews, rivalName, bidder }: { readonly reviews: readonly RoundReview[]; readonly rivalName: string; readonly bidder?: string }) {
  // The tiles count the rounds with a real choice; a Best in a flat round is counted apart.
  const { counts, flat } = choiceCounts(reviews)
  const costly = costliestBids(reviews)
  const graded = SHOWN_GRADES.reduce((total, grade) => total + counts[grade], 0) + flat
  const ungraded = reviews.length - graded
  const againstRival = reviews.some((review) => review.versus === 'rival')
  const grades = againstRival ? SHOWN_GRADES : PERFECT_GRADES
  return (
    <>
      <ul className={`grade-counts${againstRival ? ' with-missed' : ''}`} aria-label={`${bidder ? `${bidder}’s` : 'Your'} bids by grade`} data-flat={flat}>
        {grades.map((grade) => (
          <li key={grade} className={`grade-${grade}`}><strong>{counts[grade]}</strong><span>{GRADE_LABELS[grade]}</span></li>
        ))}
      </ul>
      <p className="coach-review-note">
        {graded} {graded === 1 ? 'bid' : 'bids'} graded{againstRival ? ` against the bids ${rivalName} was making` : ' against perfect play'}
        {ungraded > 0 && `; ${ungraded} not graded (${[counts.decided > 0 && 'after the result was settled', counts.forced > 0 && 'the last card'].filter(Boolean).join(', ')})`}.
      </p>
      {flat > 0 && (
        <p className="coach-review-note coach-review-flat">
          <strong>{flat === 1 ? '1 flat round' : `${flat} flat rounds`}:</strong> {flat === 1 ? 'one more bid was Best in a round' : `${flat} more bids were Best in rounds`} where at least two thirds of {bidder ? 'their' : 'your'} hand was as good as the best card. With so little to choose, {flat === 1 ? 'it is' : 'they are'} left out of the counts above.
        </p>
      )}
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
              <BidText review={review} rivalName={rivalName} bidder={bidder} />
            </li>
          ))}
        </ol>
      )}
    </>
  )
}

/**
 * The grade of one round for the round-by-round table, with the better bids when the bid missed.
 * Under it: how many of the hand's cards were as good as the best one, with a Best in a flat round
 * marked as such; and, when perfect play would call the bid an error of another size (a Best bid it
 * would punish, say), that grade.
 */
export function GradeCell({ review }: { readonly review: RoundReview | undefined }) {
  const label = useRankLabel()
  if (!review) return <td />
  const better = review.better.length > 0 && review.grade !== 'good' ? ` (${review.better.map((rank: Rank) => label(rank)).join('/')})` : ''
  const differs = review.versus === 'rival' && review.perfectGrade !== review.grade && ERRORS.includes(review.perfectGrade)
  const flat = isFlatBest(review)
  return (
    <td className={`grade grade-${flat ? 'flat' : review.grade}`}>
      {GRADE_LABELS[review.grade]}{flat ? ' · flat' : better}
      {review.versus !== null && <small className="grade-choice">{choiceText(review)}</small>}
      {differs && <small className={`grade-${review.perfectGrade}`}>Perfect play: {GRADE_LABELS[review.perfectGrade]}</small>}
    </td>
  )
}
