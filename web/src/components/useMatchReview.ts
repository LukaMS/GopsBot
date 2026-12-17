import { useEffect, useRef, useState } from 'react'
import type { PositionAnalysis } from '../bot/analysis'
import type { SearchPosition } from '../bot/search'
import type { RivalReplay } from '../bot/types'
import type { MatchState } from '../game/engine'
import { readPlayer, type PlayerRead } from '../game/readability'
import { needsAnalysis, reviewPositions, reviewRound, type RoundReview } from '../game/review'

/** What the review needs from the bot worker. */
export interface Coach {
  /** The coach's view of a position. With the rival's mix, every bid is also valued against it. */
  readonly analyze: (position: SearchPosition, rivalMix?: readonly number[]) => Promise<PositionAnalysis>
  /**
   * The rival's side of the match, replayed: the mix it played in each round (one array per round
   * played, over the rival's cards ascending) and, from a rival that keeps a model of the player,
   * what that model held in each round. Left out when the rival has no known mix, such as a person:
   * the review then grades against perfect play.
   */
  readonly rivalReplay?: (match: MatchState) => Promise<RivalReplay>
}

export type ReviewState =
  | { readonly status: 'idle' }
  /** `stage` is 'rival' while the rival's bids are replayed, then 'bids' with `done` of `total` bids analysed. */
  | { readonly status: 'running'; readonly stage: 'rival' | 'bids'; readonly done: number; readonly total: number }
  /** `read` is what the rival's model made of the player (plan 6.15); null for a rival that keeps none. */
  | { readonly status: 'done'; readonly reviews: readonly RoundReview[]; readonly read: PlayerRead | null }
  | { readonly status: 'error'; readonly message: string }

function matchKey(match: MatchState | null): string | null {
  return match ? `${match.seed}:${match.history.map((round) => `${round.humanBid}-${round.botBid}`).join(',')}` : null
}

export interface MatchReview {
  readonly state: ReviewState
  readonly start: () => void
}

/**
 * The coach's review of a finished match (plans 6.1, 6.14 and 6.15). Nothing runs until `start` is called.
 * Then the rival's rounds are replayed for the mix it played, and each graded round is analysed in
 * turn in the bot worker, so the bot can still answer a new match in between. A different match (or
 * leaving the results) drops the review.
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
    const pending = positions.filter(needsAnalysis)
    const { analyze, rivalReplay } = coach
    setStored({ key, state: { status: 'running', stage: rivalReplay && pending.length > 0 ? 'rival' : 'bids', done: 0, total: pending.length } })
    void (async () => {
      try {
        const replay = rivalReplay && pending.length > 0 ? await rivalReplay(match) : null
        if (runRef.current !== run) return
        const mixes = replay?.mixes
        if (mixes && mixes.length !== positions.length) throw new Error('The rival\'s bids could not be replayed.')
        const analyses = new Map<number, PositionAnalysis>()
        for (const [index, entry] of positions.entries()) {
          if (!needsAnalysis(entry)) continue
          setStored({ key, state: { status: 'running', stage: 'bids', done: analyses.size, total: pending.length } })
          const analysis = await analyze(entry.position, mixes?.[index])
          if (runRef.current !== run) return
          analyses.set(entry.round, analysis)
        }
        const reviews = positions.map((entry, index) => reviewRound(match.history[index], entry, analyses.get(entry.round) ?? null))
        setStored({ key, state: { status: 'done', reviews, read: readPlayer(replay?.beliefs ?? null, match) } })
      } catch (caught) {
        if (runRef.current !== run) return
        setStored({ key, state: { status: 'error', message: caught instanceof Error ? caught.message : 'The coach could not finish.' } })
      }
    })()
  }

  return { state, start }
}
