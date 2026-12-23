import { useEffect, useRef, useState } from 'react'
import type { BidAnalysis, Evidence } from '../bot/analysis'
import type { SearchPosition } from '../bot/search'
import type { MatchState, Rank } from '../game/engine'
import { needsAnalysis, reviewPositions, reviewRound, type RoundReview } from '../game/review'

/** What the review needs from the bot worker. */
export interface Coach {
  /** Judge a bid. `evidence` is what the analysis of the round before returned; round 1 has none. */
  readonly review: (position: SearchPosition, bid: Rank, rivalBid: Rank, evidence?: Evidence) => Promise<BidAnalysis>
}

export type ReviewState =
  | { readonly status: 'idle' }
  /** `done` of `total` bids have been checked. */
  | { readonly status: 'running'; readonly done: number; readonly total: number }
  | { readonly status: 'done'; readonly reviews: readonly RoundReview[] }
  | { readonly status: 'error' }

function matchKey(match: MatchState | null): string | null {
  return match ? `${match.seed}:${match.history.map((round) => `${round.humanBid}-${round.botBid}`).join(',')}` : null
}

export interface MatchReview {
  readonly state: ReviewState
  readonly start: () => void
}

/**
 * The coach's review of a finished match (plan P8.3). Nothing runs until `start` is called. Then the
 * rounds are judged in order in the bot worker, one request each, so the bot can still answer a new
 * match in between. A different match (or leaving the results) drops the review.
 */
export function useMatchReview(match: MatchState | null, coach: Coach): MatchReview {
  const key = matchKey(match)
  const [stored, setStored] = useState<{ readonly key: string | null; readonly state: ReviewState }>({ key: null, state: { status: 'idle' } })
  const runRef = useRef(0)
  const state: ReviewState = stored.key === key ? stored.state : { status: 'idle' }

  // A new match, or leaving the results, cancels a review still running.
  useEffect(() => () => {
    runRef.current += 1
  }, [key])

  function start() {
    if (!match || key === null || state.status === 'running' || state.status === 'done') return
    const run = ++runRef.current
    const positions = reviewPositions(match)
    const total = positions.filter(needsAnalysis).length
    const { review } = coach
    setStored({ key, state: { status: 'running', done: 0, total } })
    void (async () => {
      try {
        const reviews: RoundReview[] = []
        let evidence: Evidence | undefined
        for (const [index, entry] of positions.entries()) {
          const played = match.history[index]
          const analysis = needsAnalysis(entry) ? await review(entry.position, played.humanBid, played.botBid, evidence) : null
          if (runRef.current !== run) return
          if (analysis) {
            evidence = analysis.evidence
            setStored({ key, state: { status: 'running', done: index + 1, total } })
          }
          reviews.push(reviewRound(played, entry, analysis))
        }
        setStored({ key, state: { status: 'done', reviews } })
      } catch (caught) {
        console.error('The review stopped:', caught)
        if (runRef.current === run) setStored({ key, state: { status: 'error' } })
      }
    })()
  }

  return { state, start }
}
