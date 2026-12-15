import { useEffect, useRef, useState } from 'react'
import type { PositionAnalysis } from '../bot/analysis'
import type { SearchPosition } from '../bot/search'
import type { MatchState } from '../game/engine'
import { needsAnalysis, reviewPositions, reviewRound, type RoundReview } from '../game/review'

export type Analyze = (position: SearchPosition) => Promise<PositionAnalysis>

export type ReviewState =
  | { readonly status: 'idle' }
  | { readonly status: 'running'; readonly done: number; readonly total: number }
  | { readonly status: 'done'; readonly reviews: readonly RoundReview[] }
  | { readonly status: 'error'; readonly message: string }

function matchKey(match: MatchState | null): string | null {
  return match ? `${match.seed}:${match.history.map((round) => `${round.humanBid}-${round.botBid}`).join(',')}` : null
}

export interface MatchReview {
  readonly state: ReviewState
  readonly start: () => void
}

/**
 * The coach's review of a finished match (plan 6.1). Nothing runs until `start` is called; then
 * each graded round is analysed in turn in the bot worker, so the bot can still answer a new
 * match in between. A different match (or leaving the results) drops the review.
 */
export function useMatchReview(match: MatchState | null, analyze: Analyze): MatchReview {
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
    const pending = positions.filter(needsAnalysis)
    setStored({ key, state: { status: 'running', done: 0, total: pending.length } })
    void (async () => {
      try {
        const analyses = new Map<number, PositionAnalysis>()
        for (const entry of pending) {
          const analysis = await analyze(entry.position)
          if (runRef.current !== run) return
          analyses.set(entry.round, analysis)
          setStored({ key, state: { status: 'running', done: analyses.size, total: pending.length } })
        }
        const reviews = positions.map((entry, index) => reviewRound(match.history[index], entry, analyses.get(entry.round) ?? null))
        setStored({ key, state: { status: 'done', reviews } })
      } catch (caught) {
        if (runRef.current !== run) return
        setStored({ key, state: { status: 'error', message: caught instanceof Error ? caught.message : 'The coach could not finish.' } })
      }
    })()
  }

  return { state, start }
}
