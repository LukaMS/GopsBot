import { applyBidPair, startMatch, type Rank } from '../game/engine'
import { matchOutlook, pointsInPlay, prizeStatuses, scoresBeforeLastRound, TOTAL_POINTS } from '../game/table'

function play(seed: number, bids: ReadonlyArray<[Rank, Rank]>) {
  return bids.reduce((state, [human, bot]) => applyBidPair(state, human, bot), startMatch(seed))
}

describe('table information', () => {
  it('marks only the current prize at the start', () => {
    const state = startMatch(42)
    const statuses = prizeStatuses(state.history, state.currentPrize)
    expect(statuses.get(state.currentPrize!)).toBe('current')
    expect([...statuses.values()].filter((status) => status === 'upcoming')).toHaveLength(12)
  })

  it('assigns carried prizes to the winner of the next decided round', () => {
    // seed 42 deals 3, 12, 1, ...: tie on the 3, then the human takes 12 + 3.
    const state = play(42, [[5, 5], [9, 2]])
    const statuses = prizeStatuses(state.history, state.currentPrize)
    expect(statuses.get(3)).toBe('human')
    expect(statuses.get(12)).toBe('human')
    expect(statuses.get(1)).toBe('current')
  })

  it('shows a pending tie as carried, and as unclaimed once the match ends', () => {
    const tied = play(42, [[5, 5]])
    expect(prizeStatuses(tied.history, tied.currentPrize).get(3)).toBe('carried')

    let state = startMatch(5)
    for (let rank = 1; rank <= 13; rank += 1) state = applyBidPair(state, rank, rank)
    const statuses = prizeStatuses(state.history, null, true)
    expect([...statuses.values()].every((status) => status === 'unclaimed')).toBe(true)
  })

  it('counts every point not yet awarded as in play', () => {
    expect(pointsInPlay(0, 0)).toBe(TOTAL_POINTS)
    expect(TOTAL_POINTS).toBe(91)
    expect(pointsInPlay(40, 30)).toBe(21)
  })

  it('detects a clinched match as soon as one side passes half the points', () => {
    expect(matchOutlook(0, 0)).toBe('open')
    expect(matchOutlook(45, 0)).toBe('open')
    expect(matchOutlook(46, 0)).toBe('human-clinched')
    expect(matchOutlook(20, 46)).toBe('bot-clinched')
    expect(matchOutlook(45, 45)).toBe('open')
  })

  it('recovers the scores before the latest round', () => {
    const state = play(42, [[13, 1], [1, 13]])
    expect(scoresBeforeLastRound(state)).toEqual({ humanScore: 3, botScore: 0 })
    expect(scoresBeforeLastRound(play(42, [[13, 1]]))).toEqual({ humanScore: 0, botScore: 0 })
  })
})
