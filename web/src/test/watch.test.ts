import { describe, expect, it } from 'vitest'
import { applyBidPair, startMatch, type MatchState } from '../game/engine'
import { encodeBotObservation } from '../game/observation'
import { commentRound, introduceRound, seatNames, swapSides } from '../game/watch'

const NAMES = { left: 'Sable', right: 'Mara' }

/** Seed 42 deals the prizes 3, 12, 1, 11, 13, ... */
function play(bids: readonly (readonly [number, number])[], seed = 42): MatchState {
  return bids.reduce((state, [left, right]) => applyBidPair(state, left, right), startMatch(seed))
}

/** The commentary for the round after `bids` have been played. */
function comment(bids: readonly (readonly [number, number])[], next: readonly [number, number]) {
  const before = play(bids)
  const after = applyBidPair(before, next[0], next[1])
  return commentRound(before, after.history.at(-1)!, NAMES, 'numbers')
}

describe('watch mode', () => {
  it('swaps the two sides and back again', () => {
    const state = play([[5, 2], [1, 9]])
    const swapped = swapSides(state)
    expect(swapped.remainingHumanBids).toEqual(state.remainingBotBids)
    expect(swapped.remainingBotBids).toEqual(state.remainingHumanBids)
    expect([swapped.humanScore, swapped.botScore]).toEqual([state.botScore, state.humanScore])
    expect(swapSides(swapped)).toEqual(state)
  })

  it('shows each bot its own hand first in the observation', () => {
    const state = play([[5, 2], [1, 9]])
    const left = encodeBotObservation(swapSides(state), 2)
    const right = encodeBotObservation(state, 2)
    // Features 0-12 are the viewer's own hand and 13-25 the rival's.
    expect(Array.from(left.slice(0, 13))).toEqual(Array.from(right.slice(13, 26)))
    expect(Array.from(left.slice(13, 26))).toEqual(Array.from(right.slice(0, 13)))
    // Both bots see the same prize and the same carried pot.
    expect(Array.from(left.slice(39, 53))).toEqual(Array.from(right.slice(39, 53)))
  })

  it('names two players of one tier by their side of the table', () => {
    expect(seatNames('expert', 'skilled')).toEqual({ left: 'Sable', right: 'Mara' })
    expect(seatNames('expert', 'expert')).toEqual({ left: 'Sable (left)', right: 'Sable (right)' })
  })

  it('announces the round and what is carried', () => {
    expect(introduceRound(startMatch(42))).toBe('Round 1: 3 is up, a small prize.')
    expect(introduceRound(play([[4, 3], [6, 6]]))).toBe('Round 3: A is up, a small prize, with 12 carried: 13 points to win.')
    expect(introduceRound(play(Array.from({ length: 13 }, (_, index) => [index + 1, index + 1] as const)))).toBe('')
  })

  it('says who won the round and by how much', () => {
    const lines = comment([], [5, 2])
    expect(lines[0]).toBe('Sable wins 3 points with 5 over 2.')
  })

  it('explains a tie and what carries', () => {
    const lines = comment([], [5, 5])
    expect(lines[0]).toBe('Both play 5, so nobody scores. The 3-point pot carries to the next round.')
    expect(lines[1]).toContain('Ties carry the pot')
  })

  it('notes a growing carried pot', () => {
    const lines = comment([[4, 3], [6, 6]], [5, 5])
    expect(lines[0]).toBe('Both play 5, so nobody scores. The 13-point pot carries to the next round.')
    expect(lines[1]).toContain('stakes keep growing')
    expect(lines[1]).toContain('collects 13')
  })

  it('points out a big card spent on a small pot', () => {
    // Round 1 pays 3 points; 12 over 2 beats it by 10 ranks.
    const lines = comment([], [12, 2])
    expect(lines.some((line) => line.startsWith('A big card for a small pot: 12 beat 2 by 10 ranks'))).toBe(true)
  })

  it('points out a big pot let go with a low card', () => {
    // Round 5's prize is 13 on top of a 12-point carry: 25 points; the right player ducks with a 2.
    const lines = comment([[4, 3], [5, 9], [7, 7], [6, 6]], [10, 2])
    expect(lines.some((line) => line.includes('Mara let a 25-point pot go, bidding only 2'))).toBe(true)
  })

  it('points out a one-rank edge on a big pot', () => {
    const lines = comment([[4, 2], [5, 9], [3, 3], [6, 6]], [13, 12])
    expect(lines[0]).toBe('Sable wins 25 points with 13 over 12.')
    expect(lines.some((line) => line.startsWith('Just one rank separated the cards'))).toBe(true)
  })

  it('announces a lead change and a clinch', () => {
    // After round 1 Sable leads 3-0. Round 2 (a 12) goes to Mara, who takes the lead.
    const lines = comment([[5, 2]], [1, 9])
    // A first lead from 0-0 is not a lead change.
    expect(comment([], [5, 2]).some((line) => line.includes('takes the lead'))).toBe(false)
    expect(lines[0]).toBe('Mara wins 12 points with 9 over 1.')
    expect(lines).toContain('Mara takes the lead, 12–3.')
    // Winning the 13 on top of 43 points ahead clinches it: 46 beats the 45 left.
    const state: MatchState = { ...startMatch(42), humanScore: 44, botScore: 0, currentPrize: 13 }
    const after = applyBidPair(state, 13, 1)
    const clinch = commentRound(state, after.history.at(-1)!, NAMES, 'numbers')
    expect(clinch.some((line) => line.startsWith('Sable has clinched the match'))).toBe(true)
  })

  it('never writes more than three lines', () => {
    let state = startMatch(7)
    while (state.phase === 'awaiting_bid') {
      const left = state.remainingHumanBids[state.remainingHumanBids.length - 1]
      const right = state.remainingBotBids[0]
      const next = applyBidPair(state, left, right)
      const lines = commentRound(state, next.history.at(-1)!, NAMES)
      expect(lines.length).toBeGreaterThan(0)
      expect(lines.length).toBeLessThanOrEqual(3)
      state = next
    }
  })

  it('uses the card labels the player chose', () => {
    const before = play([[4, 3], [6, 6], [5, 5], [7, 7]])
    const after = applyBidPair(before, 13, 8)
    expect(commentRound(before, after.history.at(-1)!, NAMES, 'faces')[0]).toContain('with K over 8')
    expect(commentRound(before, after.history.at(-1)!, NAMES, 'numbers')[0]).toContain('with 13 over 8')
  })

  it('uses the singular for a one-point pot and stays quiet about forced choices', () => {
    // Seed 42, round 3 pays 1 point.
    expect(comment([[4, 3], [5, 9]], [3, 2])[0]).toBe('Sable wins 1 point with 3 over 2.')
    let state = startMatch(3)
    for (let round = 0; round < 12; round += 1) state = applyBidPair(state, state.remainingHumanBids[0], state.remainingBotBids[state.remainingBotBids.length - 1])
    const last = applyBidPair(state, state.remainingHumanBids[0], state.remainingBotBids[0])
    const lines = commentRound(state, last.history.at(-1)!, NAMES, 'numbers')
    expect(lines.some((line) => line.includes('A big card') || line.includes('let a') || line.includes('clinched'))).toBe(false)
  })

  it('says when only the last card is left', () => {
    let state = startMatch(3)
    for (let round = 0; round < 12; round += 1) state = applyBidPair(state, state.remainingHumanBids[0], state.remainingBotBids[state.remainingBotBids.length - 1])
    const last = applyBidPair(state, state.remainingHumanBids[0], state.remainingBotBids[0])
    expect(commentRound(state, last.history.at(-1)!, NAMES, 'numbers').at(-1)).toContain('last round')
  })
})
