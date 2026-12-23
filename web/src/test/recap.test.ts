import { describe, expect, it } from 'vitest'
import { applyBidPair, startMatch, type MatchState } from '../game/engine'
import { keyMoments, nextTier, roundOutcome, scoreSeries } from '../game/recap'

function play(bids: readonly (readonly [number, number])[], seed = 42): MatchState {
  return bids.reduce((state, [human, bot]) => applyBidPair(state, human, bot), startMatch(seed))
}

describe('recap', () => {
  it('lists cumulative scores starting from nothing', () => {
    // Seed 42 deals 3, 12, 1, ...: you take the 3, the bot the 12, then you tie the 1.
    const state = play([[5, 2], [1, 9], [3, 3]])
    expect(scoreSeries(state.history)).toEqual({ human: [0, 3, 3, 3], bot: [0, 0, 12, 12] })
  })

  it('finds the biggest pot, the longest carry and the most generous bid', () => {
    // Round 3 and 4 tie (1 then 11 carry), round 5 wins a 25-point pot with a 13 over a 12.
    const state = play([[4, 2], [5, 9], [3, 3], [6, 6], [13, 12]])
    const moments = keyMoments(state.history)
    expect(moments.biggestPot?.round).toBe(5)
    expect(moments.biggestPot?.awarded).toBe(25)
    expect(moments.longestCarry).toEqual({ from: 3, to: 4, pot: 12, takenBy: 'human' })
    // Round 1 won 4 over 2 (gap 2) doesn't count: only gaps of 3 or more are called generous.
    expect(moments.mostWasteful).toBeNull()
  })

  it('names a round won by a wide gap and prefers the smaller pot on equal gaps', () => {
    const state = play([[13, 1], [12, 2]])
    expect(keyMoments(state.history).mostWasteful?.round).toBe(1)
    // Rounds 2 and 3 both have a gap of 10; round 3 bought the smaller pot (the 1 against the 12).
    const equalGaps = play([[2, 1], [13, 3], [12, 2]])
    expect(keyMoments(equalGaps.history).mostWasteful?.round).toBe(3)
  })

  it('reports a trailing tie as unclaimed and gives nothing when there were no ties', () => {
    const none = keyMoments(play([[9, 1]]).history)
    expect(none.longestCarry).toBeNull()
    const trailing = keyMoments(play([[1, 1]]).history)
    expect(trailing.longestCarry).toMatchObject({ from: 1, to: 1, takenBy: null })
    expect(trailing.biggestPot).toBeNull()
  })

  it('moves up the tiers, then to Echo, and stops there', () => {
    expect(nextTier('beginner')).toBe('casual')
    expect(nextTier('skilled')).toBe('expert')
    expect(nextTier('expert')).toBe('adaptive')
    expect(nextTier('adaptive')).toBeNull()
  })

  it('describes each round in words', () => {
    const state = play([[5, 2], [1, 9], [3, 3]])
    expect(state.history.map((round) => roundOutcome(round, 'Pip'))).toEqual(['You +3', 'Pip +12', 'Tie · 1 carried'])
  })
})
