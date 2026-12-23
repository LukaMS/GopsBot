import { useState } from 'react'
import type { PositionAnalysis } from '../bot/analysis'
import type { SearchPosition } from '../bot/search'
import type { CardLabelStyle, MatchState } from '../game/engine'
import type { MatchRules } from '../net/protocol'
import { CoachReview } from './CoachReview'
import { KeyMoments, RoundRecap, ScoreChart } from './MatchRecap'
import { useMatchReview, type Coach } from './useMatchReview'

export type AnalyzePosition = (position: SearchPosition, rules: MatchRules) => Promise<PositionAnalysis>

interface FriendRecapProps {
  /** The match with the player in the engine's `human` seat, and the same match with the friend there. */
  readonly mine: MatchState
  readonly theirs: MatchState
  readonly rules: MatchRules
  readonly friend: string
  readonly labels: CardLabelStyle
  readonly analyze: AnalyzePosition
}

/**
 * A friend match looked back on (plan P7.6): the same chart, key moments, coach and round table as
 * after a bot's match. The coach can review either player's bids, one review for each.
 */
export function FriendRecap({ mine, theirs, rules, friend, labels, analyze }: FriendRecapProps) {
  const coach: Coach = { analyze: (position) => analyze(position, rules) }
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
      <ScoreChart match={mine} names={{ left: 'You', right: friend }} />
      <KeyMoments match={mine} labels={labels} rival={friend} />
      <CoachReview review={review} rivalName={friend} perfect bidder={bidder}>
        <div className="review-sides" role="group" aria-label="Whose bids to review">
          <button type="button" aria-pressed={side === 'mine'} onClick={() => show('mine')}>Your bids</button>
          <button type="button" aria-label={`${friend}’s bids`} aria-pressed={side === 'theirs'} onClick={() => show('theirs')}><span className="seat-name">{friend}</span>’s bids</button>
        </div>
      </CoachReview>
      <RoundRecap match={mine} labels={labels} rival={friend} reviews={review.state.status === 'done' ? review.state.reviews : undefined} graded={bidder} />
    </>
  )
}
