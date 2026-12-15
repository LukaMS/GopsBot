import { describe, expect, it } from 'vitest'
import { applyBidPair, startMatch, type MatchState, type Rank } from '../game/engine'
import { MIN_TENDENCY_BIDS, playerBids, PROFILE_DECAY, PROFILE_MATCHES, studiedMatches, tendencies, type BidRecord } from '../game/habits'
import { matchOutlook } from '../game/table'

/** Play a whole match: the player bids the prize's own card, the bot its lowest card. */
function matcherMatch(seed: number): { record: BidRecord; state: MatchState } {
  let state = startMatch(seed)
  while (state.phase !== 'complete') state = applyBidPair(state, state.currentPrize!, Math.min(...state.remainingBotBids) as Rank)
  return { record: { seed, bids: state.history.map((round) => [round.humanBid, round.botBid] as const) }, state }
}

describe('playerBids', () => {
  it('replays a match into the positions the player bid from', () => {
    const { record } = matcherMatch(42)
    const bids = playerBids([record])
    const first = startMatch(42)
    expect(bids[0]).toEqual({ hand: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], prize: first.currentPrize, carried: 0, unrevealed: [...first.remainingPrizes].sort((a, b) => a - b), bid: first.currentPrize, weight: 1 })
    for (const bid of bids) {
      expect(bid.bid).toBe(bid.prize)
      expect(bid.hand).toContain(bid.bid)
      expect(bid.unrevealed).toHaveLength(bid.hand.length - 1)
    }
  })

  it('leaves out the forced last card and the rounds after a clinch', () => {
    const { record } = matcherMatch(7)
    let state = startMatch(7)
    let counted = 0
    for (const [human, bot] of record.bids!) {
      if (state.remainingHumanBids.length > 1 && matchOutlook(state.humanScore, state.botScore) === 'open') counted += 1
      state = applyBidPair(state, human, bot)
    }
    expect(counted).toBeLessThan(13)
    expect(playerBids([record])).toHaveLength(counted)
  })

  it('returns the oldest match first, with older matches weighted down', () => {
    const newest = matcherMatch(1).record
    const oldest = matcherMatch(2).record
    const bids = playerBids([newest, oldest])
    const firstOfNewest = playerBids([newest])[0]
    expect(bids[0].weight).toBeCloseTo(PROFILE_DECAY)
    expect(bids.at(-1)!.weight).toBe(1)
    expect(bids.find((bid) => bid.weight === 1)).toEqual(firstOfNewest)
  })

  it('skips matches without bids or that the rules reject, and keeps only the latest', () => {
    const good = matcherMatch(3).record
    expect(playerBids([{}, { seed: 5 }, { seed: 5, bids: [] }])).toEqual([])
    // A record the rules engine rejects is dropped whole.
    expect(playerBids([{ seed: 3, bids: [[1, 1], [1, 2]] }])).toEqual([])
    expect(studiedMatches([{}, good, good])).toBe(2)
    const many = Array.from({ length: PROFILE_MATCHES + 5 }, () => good)
    expect(studiedMatches(many)).toBe(PROFILE_MATCHES)
    expect(playerBids(many).length).toBe(PROFILE_MATCHES * playerBids([good]).length)
  })
})

describe('tendencies', () => {
  it('summarises bid against prize', () => {
    const bids = playerBids([matcherMatch(11).record, matcherMatch(12).record, matcherMatch(13).record])
    const summary = tendencies(bids)
    expect(summary.bids).toBe(bids.length)
    expect(summary.bids).toBeGreaterThanOrEqual(MIN_TENDENCY_BIDS)
    expect(summary.nearPrize).toBe(1)
    expect(summary.meanOffset).toBe(0)
    for (const item of summary.byPrize) {
      if (item.count === 0) expect(item.mean).toBeNull()
      else expect([item.mean, item.lowest, item.highest]).toEqual([item.prize, item.prize, item.prize])
    }
  })

  it('counts low cards on small prizes and the average offset', () => {
    const hand = [1, 2, 3, 4, 5, 6] as Rank[]
    const bid = (prize: Rank, card: Rank) => ({ hand, prize, carried: 0, unrevealed: [] as Rank[], bid: card, weight: 1 })
    const summary = tendencies([bid(2, 1), bid(3, 6), bid(4, 3), bid(10, 6)])
    expect(summary.lowOnSmall).toBeCloseTo(2 / 3)
    expect(summary.meanOffset).toBeCloseTo((-1 + 3 - 1 - 4) / 4)
    expect(summary.nearPrize).toBeCloseTo(2 / 4)
    expect(tendencies([]).lowOnSmall).toBeNull()
  })
})
