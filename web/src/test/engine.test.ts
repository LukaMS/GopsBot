import fixture from '../../../contracts/fixtures/seed-42-match.json'
import { applyBidPair, dealOf, replayRound, shuffledPrizes, startDrawnMatch, startMatch, type Rank } from '../game/engine'

describe('GOPS rules engine', () => {
  it('uses the cross-runtime seeded prize order', () => {
    expect(shuffledPrizes(fixture.seed)).toEqual(fixture.prizeOrder)
  })

  it('matches the shared complete-match fixture', () => {
    let state = startMatch(fixture.seed)
    for (let index = 0; index < 13; index += 1) {
      state = applyBidPair(state, fixture.humanBids[index], fixture.botBids[index])
    }
    expect({
      humanScore: state.humanScore,
      botScore: state.botScore,
      carriedPot: state.carriedPot,
      winner: state.winner,
    }).toEqual(fixture.expected)
    expect(state.phase).toBe('complete')
    expect(state.remainingHumanBids).toHaveLength(0)
    expect(state.remainingBotBids).toHaveLength(0)
  })

  it('carries every tied prize and leaves the final pot unawarded', () => {
    let state = startMatch(5)
    for (let rank = 1; rank <= 13; rank += 1) state = applyBidPair(state, rank, rank)
    expect(state.humanScore).toBe(0)
    expect(state.botScore).toBe(0)
    expect(state.carriedPot).toBe(91)
    expect(state.winner).toBe('draw')
  })

  it('rejects unavailable and invalid bids without mutating the state', () => {
    const original = startMatch(3)
    const next = applyBidPair(original, 1, 2)
    expect(original.remainingHumanBids).toContain(1)
    expect(() => applyBidPair(next, 1, 3)).toThrow('not available')
    expect(() => applyBidPair(next, 99, 3)).toThrow('ranks from 1 to 13')
  })

  it('conserves all 91 prize points across varied legal games', () => {
    for (let seed = 0; seed < 250; seed += 1) {
      let state = startMatch(seed)
      const human = shuffledPrizes(seed + 1000)
      const bot = shuffledPrizes(seed + 2000)
      for (let round = 0; round < 13; round += 1) {
        state = applyBidPair(state, human[round] as Rank, bot[round] as Rank)
      }
      expect(state.humanScore + state.botScore + state.carriedPot).toBe(91)
    }
  })
})

describe('a match whose prizes are drawn round by round', () => {
  const order = shuffledPrizes(42, 7)

  it('plays exactly as the same order dealt from a seed', () => {
    let drawn = startDrawnMatch(42, order[0], 7)
    let dealt = startMatch(42, 7)
    while (dealt.phase !== 'complete') {
      const [human, bot] = [dealt.remainingHumanBids[0], dealt.remainingBotBids[dealt.round % 2 ? 0 : dealt.remainingBotBids.length - 1]]
      drawn = applyBidPair(drawn, human, bot, order[drawn.round])
      dealt = applyBidPair(dealt, human, bot)
      expect({ ...drawn, remainingPrizes: [] }).toEqual({ ...dealt, drawn: true, remainingPrizes: [] })
      expect(drawn.remainingPrizes).toEqual([...dealt.remainingPrizes].sort((a, b) => a - b))
    }
    // It can be rebuilt from itself, though its seed alone would deal something else.
    let again = dealOf(drawn)
    while (again.history.length < drawn.history.length) again = replayRound(again, drawn)
    expect(again).toEqual(drawn)
  })

  it('never makes up a prize', () => {
    const state = startDrawnMatch(42, 5, 7)
    expect(state.remainingPrizes).toEqual([1, 2, 3, 4, 6, 7])
    expect(() => applyBidPair(state, 1, 2)).toThrow(/has to be drawn/)
    expect(() => applyBidPair(state, 1, 2, 5)).toThrow(/Prize 5/)
    expect(() => applyBidPair(state, 1, 2, 8)).toThrow(/Prize 8/)
    expect(() => startDrawnMatch(42, 9, 7)).toThrow(/Prize 9/)
  })
})
