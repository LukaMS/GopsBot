import { totalPoints, type MatchState, type Rank } from './engine'
import { discardedPoints, pointsInPlay } from './table'

/**
 * Observation versions, shared with `training/gops_rl/environment.py` and checked against
 * `contracts/fixtures/observation-v2.json` on both sides.
 *
 * - v1 (56 features): the shipped v1 models.
 * - v2 (60 features): v1 plus score difference, points in play, pot share and points needed to clinch.
 *
 * Each model's manifest entry says which version it reads.
 */
export const OBSERVATION_SIZES = { 1: 56, 2: 60 } as const
export type ObservationVersion = keyof typeof OBSERVATION_SIZES
export const LATEST_OBSERVATION_VERSION: ObservationVersion = 2
/** The version the currently shipped (v1) models use; the new tiers in plan tasks 2.3 and 1.7 ship v2. */
export const OBSERVATION_VERSION: ObservationVersion = 1
export const OBSERVATION_SIZE = OBSERVATION_SIZES[OBSERVATION_VERSION]

export function isObservationVersion(value: unknown): value is ObservationVersion {
  return value === 1 || value === 2
}

export function observationSize(version: ObservationVersion): number {
  return OBSERVATION_SIZES[version]
}

/** Fewest further points that guarantee finishing strictly ahead (0 once clinched). */
export function clinchNeed(own: number, opponent: number, inPlay: number): number {
  return Math.max(0, Math.floor((opponent + inPlay - own) / 2) + 1)
}

function mask(cards: readonly Rank[]): number[] {
  const held = new Set(cards)
  return Array.from({ length: 13 }, (_, index) => (held.has((index + 1) as Rank) ? 1 : 0))
}

function oneHot(rank: Rank | null): number[] {
  return Array.from({ length: 13 }, (_, index) => (rank === index + 1 ? 1 : 0))
}

/**
 * The bot's view of the table (only public information), in the given observation version. Quick
 * games (plan 6.7) use the same features, scaled by the deal's own total and length, as
 * `GOPSEnvironment.observe` does for any deck size; their models are trained per deck size.
 */
export function encodeBotObservation(state: MatchState, version: ObservationVersion = OBSERVATION_VERSION): Float32Array {
  if (state.phase !== 'awaiting_bid' || state.currentPrize === null) {
    throw new Error('A bot observation requires an active round.')
  }
  const total = totalPoints(state.deckSize)
  const features = [
    ...mask(state.remainingBotBids),
    ...mask(state.remainingHumanBids),
    ...mask(state.remainingPrizes),
    ...oneHot(state.currentPrize),
    state.carriedPot / total,
    state.botScore / total,
    state.humanScore / total,
    (state.round - 1) / Math.max(1, state.deckSize - 1),
  ]
  if (version >= 2) {
    // Under "ties discard" (plan 6.7) the lost ties are out of play, as in Python's observe.
    const inPlay = pointsInPlay(state.humanScore, state.botScore, state.deckSize, discardedPoints(state.history))
    features.push(
      (state.botScore - state.humanScore) / total,
      inPlay / total,
      (state.carriedPot + state.currentPrize) / inPlay,
      clinchNeed(state.botScore, state.humanScore, inPlay) / total,
    )
  }
  return new Float32Array(features)
}
