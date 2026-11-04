import match from '../../../contracts/fixtures/seed-42-match.json'
import fixture from '../../../contracts/fixtures/observation-v2.json'
import { applyBidPair, startMatch, type MatchState } from '../game/engine'
import {
  clinchNeed,
  encodeBotObservation,
  isObservationVersion,
  LATEST_OBSERVATION_VERSION,
  OBSERVATION_SIZE,
  OBSERVATION_SIZES,
  observationSize,
} from '../game/observation'

describe('bot observation contract', () => {
  it('encodes only public table information in the versioned 56 features', () => {
    const state = startMatch(42)
    const observation = encodeBotObservation(state)
    expect(observation).toHaveLength(OBSERVATION_SIZE)
    expect([...observation.slice(0, 13)]).toEqual(Array(13).fill(1))
    expect([...observation.slice(13, 26)]).toEqual(Array(13).fill(1))
    expect(observation.slice(39, 52).reduce((sum, value) => sum + value, 0)).toBe(1)
    expect([...observation.slice(52)]).toEqual([0, 0, 0, 0])
  })

  it('updates remaining-card masks and normalized round values', () => {
    const next = applyBidPair(startMatch(42), 1, 13)
    const observation = encodeBotObservation(next)
    expect(observation[12]).toBe(0)
    expect(observation[13]).toBe(0)
    expect(observation[55]).toBeCloseTo(1 / 12)
  })

  it('matches the Python fixture in v1 and v2 for every round of the seed-42 match', () => {
    expect(fixture.latestVersion).toBe(LATEST_OBSERVATION_VERSION)
    expect(fixture.sizes).toEqual({ v1: OBSERVATION_SIZES[1], v2: OBSERVATION_SIZES[2] })
    let state: MatchState = startMatch(match.seed)
    fixture.rounds.forEach((round, index) => {
      expect(state.round).toBe(round.round)
      const v1 = encodeBotObservation(state, 1)
      const v2 = encodeBotObservation(state, 2)
      // Both sides store float32 values, so they must agree exactly.
      expect([...v1]).toEqual([...new Float32Array(round.bot.v1)])
      expect([...v2]).toEqual([...new Float32Array(round.bot.v2)])
      expect([...v2.slice(0, 56)]).toEqual([...v1])
      state = applyBidPair(state, match.humanBids[index], match.botBids[index])
    })
    expect(state.phase).toBe('complete')
  })

  it('computes the points needed to clinch', () => {
    expect(clinchNeed(0, 0, 91)).toBe(46)
    expect(clinchNeed(46, 0, 45)).toBe(0)
    expect(clinchNeed(40, 10, 41)).toBe(6)
    expect(clinchNeed(0, 50, 41)).toBe(46)
  })

  it('recognises supported observation versions', () => {
    expect(isObservationVersion(1) && isObservationVersion(2)).toBe(true)
    expect(isObservationVersion(3) || isObservationVersion('2')).toBe(false)
    expect(observationSize(2)).toBe(60)
  })
})
