import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { analyzePosition, type PositionAnalysis } from '../bot/analysis'
import { parseMlp } from '../bot/mlp'
import { searchStrategy, type SearchPosition } from '../bot/search'
import { applyBidPair, startMatch, type Rank, type RoundResult } from '../game/engine'
import {
  biggestMistakes,
  gradeCounts,
  gradeFor,
  GRADE_LIMITS,
  needsAnalysis,
  playerPosition,
  reviewPositions,
  reviewRound,
  suggestedBids,
  type ReviewPosition,
} from '../game/review'

const bytes = readFileSync(resolve(__dirname, '../../public/models/expert-v2.gmlp'))
const expert = parseMlp(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
const casualBytes = readFileSync(resolve(__dirname, '../../public/models/casual-v2.gmlp'))
const casual = parseMlp(casualBytes.buffer.slice(casualBytes.byteOffset, casualBytes.byteOffset + casualBytes.byteLength) as ArrayBuffer)

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0)

function expectConsistent(analysis: PositionAnalysis, position: SearchPosition) {
  expect(analysis.cards).toEqual([...position.own].sort((a, b) => a - b))
  expect(analysis.best).toHaveLength(position.own.length)
  expect(sum(analysis.best)).toBeCloseTo(1, 9)
  // Against the rival's equilibrium mix no bid beats the game's value, and best play's bids all reach it.
  const top = Math.max(...analysis.bidValues)
  expect(top).toBeCloseTo(analysis.value, 6)
  analysis.best.forEach((weight, index) => {
    if (weight > 1e-6) expect(analysis.bidValues[index]).toBeCloseTo(top, 6)
  })
  for (const value of [...analysis.bidValues, analysis.value]) {
    expect(value).toBeGreaterThanOrEqual(0)
    expect(value).toBeLessThanOrEqual(1)
  }
}

describe('coach analysis', () => {
  it('reads round 1 from the shipped matrices and agrees with the bot\'s openings', () => {
    const position = playerPosition(startMatch(42))
    const analysis = analyzePosition(expert, position)
    expect(analysis.source).toBe('opening')
    expectConsistent(analysis, position)
    const opening = searchStrategy(expert, position)
    analysis.best.forEach((weight, index) => expect(weight).toBeCloseTo(opening.strategy[index], 4))
  })

  it('uses the network search in the middle game and the exact solver at the end', () => {
    let state = startMatch(7)
    const sources: string[] = []
    while (state.remainingHumanBids.length > 1) {
      const position = playerPosition(state)
      const analysis = analyzePosition(expert, position)
      expectConsistent(analysis, position)
      sources.push(analysis.source)
      if (analysis.source === 'endgame') {
        const bot = searchStrategy(expert, position)
        analysis.best.forEach((weight, index) => expect(weight).toBeCloseTo(bot.strategy[index], 9))
      }
      // Both sides play the lowest card, so every round ties and the pot keeps growing.
      state = applyBidPair(state, state.remainingHumanBids[0], state.remainingBotBids[0])
    }
    expect(sources).toEqual(['opening', ...Array(7).fill('network'), ...Array(4).fill('endgame')])
  })

  it('needs a search model', () => {
    expect(() => analyzePosition(casual, playerPosition(startMatch(1)))).toThrow(/search model/)
  })

  it('calls an Ace thrown at the last big pot a blunder', () => {
    // Two cards each: the King prize is up now and the 2 after it. Bidding the Ace hands over the King.
    const position: SearchPosition = { round: 12, own: [1, 13], rival: [6, 12], unrevealed: [2], prize: 13, carried: 0, ownScore: 38, rivalScore: 38 }
    const analysis = analyzePosition(expert, position)
    const review = reviewRound(
      { round: 12, prize: 13, potValue: 13, humanBid: 1, botBid: 12, winner: 'bot', awarded: 13, carriedAfter: 0, humanScore: 38, botScore: 51 },
      { round: 12, position, decided: false },
      analysis,
    )
    expect(review.grade).toBe('blunder')
    expect(review.loss).toBeGreaterThan(0.4)
    expect(review.better).toEqual([13])
    expect(review.direction).toBe('low')
  })
})

describe('post-game review', () => {
  // A full match where the player bids high cards on small prizes: plenty to grade.
  function playedMatch() {
    let state = startMatch(42)
    while (state.phase === 'awaiting_bid') {
      const own = [...state.remainingHumanBids].sort((a, b) => Math.abs(a - (14 - state.currentPrize!)) - Math.abs(b - (14 - state.currentPrize!)))
      const bot = [...state.remainingBotBids].sort((a, b) => Math.abs(a - state.currentPrize!) - Math.abs(b - state.currentPrize!))
      state = applyBidPair(state, own[0], bot[0])
    }
    return state
  }

  it('replays the match into the position before every round', () => {
    const match = playedMatch()
    const positions = reviewPositions(match)
    expect(positions).toHaveLength(13)
    positions.forEach((entry, index) => {
      const round = match.history[index]
      expect(entry.round).toBe(round.round)
      expect(entry.position.prize).toBe(round.prize)
      expect(entry.position.own).toContain(round.humanBid)
      expect(entry.position.rival).toContain(round.botBid)
      expect(entry.position.carried + entry.position.prize).toBe(round.potValue)
      expect(entry.position.own).toHaveLength(14 - round.round)
    })
    expect(needsAnalysis(positions[12])).toBe(false)
  })

  it('grades every round and picks the worst few mistakes', () => {
    const match = playedMatch()
    const reviews = reviewPositions(match).map((entry, index) =>
      reviewRound(match.history[index], entry, needsAnalysis(entry) ? analyzePosition(expert, entry.position) : null))
    expect(reviews.at(-1)?.grade).toBe('forced')
    const counts = gradeCounts(reviews)
    expect(sum(Object.values(counts))).toBe(13)
    const mistakes = biggestMistakes(reviews)
    expect(mistakes.length).toBeGreaterThan(0)
    expect(mistakes.length).toBeLessThanOrEqual(3)
    for (let i = 1; i < mistakes.length; i += 1) expect(mistakes[i - 1].loss).toBeGreaterThanOrEqual(mistakes[i].loss)
    for (const mistake of mistakes) {
      expect(mistake.loss).toBeGreaterThanOrEqual(GRADE_LIMITS.good)
      expect(mistake.better.length).toBeGreaterThan(0)
      expect(mistake.better).not.toContain(mistake.bid)
      expect(mistake.direction).not.toBeNull()
    }
  })

  it('leaves rounds after the result was settled ungraded', () => {
    // Seed 42: winning the first seven rounds clinches the match (as in the e2e "Finish now" test).
    let state = startMatch(42)
    ;[7, 1, 2, 3, 4, 5, 6].forEach((bot, index) => { state = applyBidPair(state, 13 - index, bot) })
    while (state.phase === 'awaiting_bid') state = applyBidPair(state, state.remainingHumanBids[0], state.remainingBotBids[0])
    const positions = reviewPositions(state)
    expect(positions.map((entry) => entry.decided)).toEqual([...Array(7).fill(false), ...Array(6).fill(true)])
    const review = reviewRound(state.history[9], positions[9], null)
    expect(review).toMatchObject({ grade: 'decided', loss: 0, better: [] })
  })

  it('maps losses to grades at the published limits', () => {
    expect(gradeFor(0)).toBe('best')
    expect(gradeFor(GRADE_LIMITS.best)).toBe('good')
    expect(gradeFor(GRADE_LIMITS.good)).toBe('inaccuracy')
    expect(gradeFor(GRADE_LIMITS.inaccuracy)).toBe('mistake')
    expect(gradeFor(GRADE_LIMITS.mistake)).toBe('blunder')
  })

  it('names the likeliest bids of a mix, or the single likeliest of a thin one', () => {
    const analysis = (best: number[]): PositionAnalysis => ({ cards: [2, 5, 7, 9] as Rank[], best, bidValues: [0.5, 0.5, 0.5, 0.5], value: 0.5, source: 'network' })
    expect(suggestedBids(analysis([0.05, 0.6, 0.3, 0.05])).map((option) => option.rank)).toEqual([5, 7])
    expect(suggestedBids(analysis([0.25, 0.25, 0.25, 0.25])).map((option) => option.rank)).toEqual([2, 5, 7])
    expect(suggestedBids(analysis([0.09, 0.08, 0.08, 0.75])).map((option) => option.rank)).toEqual([9])
    expect(suggestedBids({ ...analysis([0.09, 0.09, 0.09, 0.09]), best: [0.09, 0.09, 0.09, 0.09] }).map((option) => option.rank)).toEqual([2])
  })

  it('needs an analysis for a graded round', () => {
    const state = startMatch(3)
    const position: ReviewPosition = { round: 1, position: playerPosition(state), decided: false }
    const result: RoundResult = applyBidPair(state, 5, 6).history[0]
    expect(() => reviewRound(result, position, null)).toThrow(/no analysis/)
  })
})
