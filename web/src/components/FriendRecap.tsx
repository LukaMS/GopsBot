import { useState } from 'react'
import type { CardLabelStyle, MatchState } from '../game/engine'
import type { MatchRules } from '../net/protocol'
import { CoachReview } from './CoachReview'
import { KeyMoments, RoundRecap, ScoreChart } from './MatchRecap'
import { useMatchReview, type Coach } from './useMatchReview'

/** The coach's judgement of a bid made under these rules. */
export type ReviewBid = (rules: MatchRules, ...bid: Parameters<Coach['review']>) => ReturnType<Coach['review']>

interface FriendRecapProps {
  /** The match with the player in the engine's `human` seat, and the same match with the friend there. */
  readonly mine: MatchState
  readonly theirs: MatchState
  readonly rules: MatchRules
  readonly friend: string
  readonly labels: CardLabelStyle
  readonly reviewBid: ReviewBid
}

/**
 * A friend match looked back on (plan P7.6): the same chart, key moments, coach and round table as
 * after a bot's match. The coach can review either player's bids, one review for each.
 */
export function FriendRecap({ mine, theirs, rules, friend, labels, reviewBid }: FriendRecapProps) {
  const coach: Coach = { review: (...bid) => reviewBid(rules, ...bid) }
  const [side, setSide] = useState<'mine' | 'theirs'>('mine')
  const reviews = { mine: useMatchReview(mine, coach), theirs: useMatchReview(theirs, coach) }
  const review = reviews[side]
  const bidder = side === 'theirs' ? friend : undefined

  /** Once one player's review was asked for, a switch goes straight to the other's. */
  function show(next: 'mine' | 'theirs') {
    setSide(next)
    if (review.state.status !== 'idle' && reviews[next].state.status === 'idle') reviews[next].start()
  }

  return (
    <>
      <CoachReview review={review} rivalName={friend} bidder={bidder}>
        <div className="review-sides" role="group" aria-label="Whose bids to review">
          <button type="button" aria-pressed={side === 'mine'} onClick={() => show('mine')}>Your bids</button>
          <button type="button" aria-label={`${friend}’s bids`} aria-pressed={side === 'theirs'} onClick={() => show('theirs')}><span className="seat-name">{friend}</span>’s bids</button>
        </div>
      </CoachReview>
      <KeyMoments match={mine} labels={labels} rival={friend} />
      <ScoreChart match={mine} rival={friend} />
      <RoundRecap match={mine} labels={labels} rival={friend} reviews={review.state.status === 'done' ? review.state.reviews : undefined} graded={bidder} />
    </>
  )
}
