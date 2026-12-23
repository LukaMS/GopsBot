import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { analyzePosition, type PositionAnalysis } from '../bot/analysis'
import { AdaptiveEngine, createEngine, engineForModel, followRounds, replayMixes, type BidMix } from '../bot/engines'
import { parseMlp } from '../bot/mlp'
import { sampleStrategy, searchStrategy, type SearchPosition } from '../bot/search'
import { applyBidPair, startDrawnMatch, startMatch, type MatchState, type Rank, type RoundResult } from '../game/engine'
import { playerBids } from '../game/habits'
import { encodeBotObservation } from '../game/observation'
import {
  bestReplies,
  choiceCounts,
  costliestBids,
  FLAT_SHARE,
  gradeCounts,
  gradeFor,
  GRADE_LIMITS,
  isCostly,
  isFlatBest,
  needsAnalysis,
  perfectGradeCounts,
  playerPosition,
  reviewPositions,
  reviewRound,
  rivalRounds,
  SOUND_LIMIT,
  suggestedBids,
  type ReviewPosition,
  type RoundReview,
} from '../game/review'
import { aCard, choiceText, explainBid, lossText, oddsText } from '../game/reviewText'
import { RIVALS, simulate, STYLES, type Models } from '../../scripts/coach-sim'

const bytes = readFileSync(resolve(__dirname, '../../public/models/expert-v2.gmlp'))
const expert = parseMlp(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
const casualBytes = readFileSync(resolve(__dirname, '../../public/models/casual-v2.gmlp'))
const casual = parseMlp(casualBytes.buffer.slice(casualBytes.byteOffset, casualBytes.byteOffset + casualBytes.byteLength) as ArrayBuffer)

const skilledBytes = readFileSync(resolve(__dirname, '../../public/models/skilled-v2.gmlp'))
const beginnerText = readFileSync(resolve(__dirname, '../../public/models/beginner-v2.json'), 'utf8')
const expertBuffer = () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0)

/** The card nearest `target`, the lower one on a tie. */
function nearest(hand: readonly Rank[], target: number): Rank {
  return [...hand].sort((a, b) => Math.abs(a - target) - Math.abs(b - target) || a - b)[0]
}

/** A seeded stream for the bot's draws. */
function seeded(seed: number): () => number {
  let value = seed >>> 0
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0
    return value / 4294967296
  }
}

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

  it('values every bid against the rival\'s own mix too', () => {
    let state = startMatch(11)
    state = applyBidPair(state, 4, 9)
    state = applyBidPair(state, 13, 2)
    const position = playerPosition(state)
    const plain = analyzePosition(expert, position)
    expect(plain.rival).toBeUndefined()
    // The equilibrium mix as the rival's reproduces the perfect-play values.
    const rivalEquilibrium = searchStrategy(expert, { ...position, own: position.rival, rival: position.own, ownScore: position.rivalScore, rivalScore: position.ownScore })
    expect(rivalEquilibrium.cards).toEqual([...position.rival].sort((a, b) => a - b))
    // A rival who always bids its lowest card: every bid above it takes the pot, so the cheapest winner is best.
    const lowest = position.rival.map((_, index) => (index === 0 ? 1 : 0))
    const analysis = analyzePosition(expert, position, lowest)
    expect(analysis.bidValues).toEqual(plain.bidValues)
    expect(analysis.rival!.cards).toEqual([...position.rival].sort((a, b) => a - b))
    expect(analysis.rival!.mix).toEqual(lowest)
    expect(analysis.rival!.bidValues).toHaveLength(position.own.length)
    for (const value of analysis.rival!.bidValues) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1)
    }
    // Knowing the rival's bid can only help: the best reply is worth at least the equilibrium value.
    expect(Math.max(...analysis.rival!.bidValues)).toBeGreaterThanOrEqual(analysis.value - 1e-9)
    // A mix that is rescaled is normalised; one of the wrong length or total is refused.
    expect(analyzePosition(expert, position, lowest.map((weight) => weight * 1.0004)).rival!.mix).toEqual(lowest)
    expect(() => analyzePosition(expert, position, lowest.slice(1))).toThrow(/does not fit/)
    expect(() => analyzePosition(expert, position, lowest.map(() => 0.5))).toThrow(/does not fit/)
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
    // Without the rival's mix the review is against perfect play, where nothing is a missed chance.
    expect(counts.missed).toBe(0)
    expect(perfectGradeCounts(reviews)).toEqual(counts)
    for (const review of reviews) expect(review.versus).toBe(review.grade === 'forced' || review.grade === 'decided' ? null : 'perfect')
    const mistakes = costliestBids(reviews)
    expect(mistakes.length).toBeGreaterThan(0)
    expect(mistakes.length).toBeLessThanOrEqual(3)
    for (let i = 1; i < mistakes.length; i += 1) expect(mistakes[i - 1].loss).toBeGreaterThanOrEqual(mistakes[i].loss)
    for (const mistake of mistakes) {
      expect(mistake.loss).toBeGreaterThanOrEqual(GRADE_LIMITS.good)
      expect(['inaccuracy', 'mistake', 'blunder']).toContain(mistake.grade)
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
    expect(review).toMatchObject({ grade: 'decided', perfectGrade: 'decided', versus: null, loss: 0, perfectLoss: 0, better: [], read: null, fine: 0, flat: false, options: 4 })
  })

  it('maps losses to grades at the published limits', () => {
    expect(gradeFor(0)).toBe('best')
    expect(gradeFor(GRADE_LIMITS.best)).toBe('good')
    expect(gradeFor(GRADE_LIMITS.good)).toBe('inaccuracy')
    expect(gradeFor(GRADE_LIMITS.inaccuracy)).toBe('mistake')
    expect(gradeFor(GRADE_LIMITS.mistake)).toBe('blunder')
  })

  it('calls a costly bid that was sound against perfect play a missed chance', () => {
    const sound = SOUND_LIMIT - 0.001
    // The best reply is Best whatever perfect play thinks of it.
    expect(gradeFor(0, 0.3)).toBe('best')
    expect(gradeFor(GRADE_LIMITS.best, sound)).toBe('good')
    // A sound bid is never an error: Good up to an Inaccuracy's worth, a missed chance beyond it.
    expect(gradeFor(GRADE_LIMITS.good, sound)).toBe('good')
    expect(gradeFor(GRADE_LIMITS.inaccuracy, sound)).toBe('missed')
    expect(gradeFor(0.4, 0)).toBe('missed')
    // An unsound one keeps the error ladder, by what it cost against the rival.
    expect(gradeFor(GRADE_LIMITS.good, SOUND_LIMIT)).toBe('inaccuracy')
    expect(gradeFor(GRADE_LIMITS.inaccuracy, SOUND_LIMIT)).toBe('mistake')
    expect(gradeFor(GRADE_LIMITS.mistake, SOUND_LIMIT)).toBe('blunder')
    expect((['best', 'good', 'inaccuracy', 'missed', 'mistake', 'blunder', 'decided', 'forced'] as const).filter(isCostly)).toEqual(['missed', 'mistake', 'blunder'])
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

describe('grading against the rival faced (plan 6.14)', () => {
  const position: ReviewPosition = { round: 5, position: { round: 5, own: [2, 5, 9], rival: [3, 6, 8], unrevealed: [4, 7], prize: 6, carried: 0, ownScore: 10, rivalScore: 12 }, decided: false }
  const result = (bid: Rank): RoundResult => ({ round: 5, prize: 6, potValue: 6, humanBid: bid, botBid: 6, winner: bid > 6 ? 'human' : 'bot', awarded: 6, carriedAfter: 0, humanScore: 10, botScore: 18 })
  /** Perfect play hardly tells the three cards apart; this rival bids its 6 four times in five, so only the 9 takes the pot. */
  const analysis: PositionAnalysis = {
    cards: [2, 5, 9],
    best: [0.2, 0.5, 0.3],
    bidValues: [0.5, 0.5, 0.49],
    value: 0.5,
    source: 'network',
    rival: { cards: [3, 6, 8], mix: [0.1, 0.8, 0.1], bidValues: [0.42, 0.45, 0.7] },
  }

  it('grades the bid against the rival\'s mix and keeps the perfect-play number beside it', () => {
    const review = reviewRound(result(5), position, analysis)
    expect(review.versus).toBe('rival')
    expect(review.loss).toBeCloseTo(0.25, 9)
    expect(review.perfectLoss).toBe(0)
    expect(review.perfectGrade).toBe('best')
    // Sound against perfect play, a quarter of a win given up against this rival: a missed chance.
    expect(review.grade).toBe('missed')
    expect(review.better).toEqual([9])
    expect(review.direction).toBe('low')
    expect(review.read).toEqual({ likely: [{ rank: 6, share: 0.8 }], reply: 9, replyTakes: 1, replyTies: 0, bidTakes: 0.1, bidTies: 0 })
  })

  it('calls the best reply Best even when perfect play would not bid it', () => {
    const risky: PositionAnalysis = { ...analysis, bidValues: [0.5, 0.5, 0.3] }
    const review = reviewRound(result(9), position, risky)
    expect(review).toMatchObject({ grade: 'best', loss: 0, better: [], direction: null, perfectGrade: 'blunder' })
    expect(review.perfectLoss).toBeCloseTo(0.2, 9)
    expect(review.read?.reply).toBe(9)
  })

  it('calls a bid that is bad on both measures an error', () => {
    const unsound: PositionAnalysis = { ...analysis, bidValues: [0.4, 0.5, 0.49] }
    const review = reviewRound(result(2), position, unsound)
    expect(review.grade).toBe('blunder')
    expect(review.loss).toBeCloseTo(0.28, 9)
    expect(review.perfectLoss).toBeCloseTo(0.1, 9)
    expect(review.perfectGrade).toBe('mistake')
    // The same bid with a smaller price against the rival is a Mistake, and below that an Inaccuracy.
    const cheaper = (value: number): PositionAnalysis => ({ ...unsound, rival: { ...unsound.rival!, bidValues: [value, 0.45, 0.7] } })
    expect(reviewRound(result(2), position, cheaper(0.62)).grade).toBe('mistake')
    expect(reviewRound(result(2), position, cheaper(0.67)).grade).toBe('inaccuracy')
  })

  it('names every reply within a Best bid\'s margin of the top, best first', () => {
    const rival = { cards: [3, 6, 8] as Rank[], mix: [0.1, 0.8, 0.1], bidValues: [0.698, 0.45, 0.7, 0.699] }
    expect(bestReplies(rival, [2, 5, 9, 10])).toEqual([9, 10, 2])
    expect(bestReplies(rival, [2, 5, 9, 10], 2)).toEqual([9, 10])
    const between = reviewRound(result(5), { ...position, position: { ...position.position, own: [2, 5, 9, 10] } }, { ...analysis, cards: [2, 5, 9, 10], best: [0.25, 0.25, 0.25, 0.25], bidValues: [0.5, 0.5, 0.5, 0.5], rival })
    expect(between.direction).toBe('between')
  })

  it('counts both measures and ranks the costliest bids, missed chances included', () => {
    const reviews: RoundReview[] = [
      reviewRound(result(5), position, analysis),
      reviewRound(result(9), position, analysis),
      reviewRound({ ...result(2), round: 6 }, { ...position, round: 6 }, { ...analysis, bidValues: [0.4, 0.5, 0.49] }),
    ]
    expect(gradeCounts(reviews)).toMatchObject({ best: 1, missed: 1, blunder: 1 })
    expect(perfectGradeCounts(reviews)).toMatchObject({ best: 1, good: 1, mistake: 1, missed: 0 })
    expect(costliestBids(reviews).map((review) => [review.round, review.grade])).toEqual([[6, 'blunder'], [5, 'missed']])
    // A sound bid that cost a little against the rival is Good, and isn't listed.
    const slight = reviewRound(result(5), position, { ...analysis, rival: { ...analysis.rival!, bidValues: [0.42, 0.66, 0.7] } })
    expect(slight).toMatchObject({ grade: 'good', perfectGrade: 'best', direction: null })
    expect(costliestBids([slight])).toEqual([])
  })

  it('says why in terms of the rival', () => {
    const label = (rank: Rank) => (rank === 1 ? 'A' : rank === 13 ? 'K' : String(rank))
    const low = explainBid(reviewRound(result(5), position, analysis), 'Mara', label)
    expect(low).toBe('You bid 5 on the 6 prize. Mara mostly bids 6 here. A 9 takes the pot almost always; your 5 about one time in ten. That left about 25% of your win chance on the table. Against perfect play the bid was sound.')
    // Too high: the cheaper card wins as often, or the big card is worth more later.
    const spend: PositionAnalysis = { ...analysis, cards: [5, 9, 13], bidValues: [0.4, 0.5, 0.3], rival: { cards: [3, 6, 8], mix: [0.1, 0.8, 0.1], bidValues: [0.45, 0.7, 0.5] } }
    const spent = { ...position, position: { ...position.position, own: [5, 9, 13] as Rank[] } }
    expect(explainBid(reviewRound(result(13), spent, spend), 'Pip', label)).toBe(
      'You bid K on the 6 prize. Pip mostly bids 6 here. A 9 takes the pot almost always as well, and keeps the K for later. That gave away about 20% of your win chance against Pip, and about 20% against perfect play.',
    )
    const dump: PositionAnalysis = { ...spend, rival: { cards: [3, 6, 8], mix: [0.34, 0.33, 0.33], bidValues: [0.7, 0.6, 0.5] } }
    expect(explainBid(reviewRound({ ...result(13), potValue: 9 }, spent, dump), 'Pip', label)).toBe(
      'You bid K on the 6 prize (a pot of 9). Pip mostly bids 3, 6 or 8 here. Your K takes the pot almost always and a 5 about one time in three, but the K is worth more on a later prize. That gave away about 20% of your win chance against Pip, and about 20% against perfect play.',
    )
    // A tie is named when it is a likely outcome, and a spread mix is called hard to call.
    const tied: PositionAnalysis = { ...analysis, cards: [2, 6, 9], rival: { cards: [3, 6, 8], mix: [0.1, 0.8, 0.1], bidValues: [0.42, 0.45, 0.7] } }
    expect(explainBid(reviewRound(result(6), { ...position, position: { ...position.position, own: [2, 6, 9] } }, tied), 'Mara', label)).toContain('your 6 about one time in ten and ties about four times in five.')
    // The rival's likely bids are named lowest first.
    const two: PositionAnalysis = { ...analysis, rival: { cards: [3, 6, 8], mix: [0.1, 0.4, 0.5], bidValues: [0.42, 0.45, 0.7] } }
    expect(explainBid(reviewRound(result(5), position, two), 'Mara', label)).toContain('Mara mostly bids 6 or 8 here.')
    const spread: PositionAnalysis = { ...analysis, rival: { cards: [3, 6, 8, 10, 11, 12, 13], mix: [0.14, 0.14, 0.14, 0.14, 0.14, 0.15, 0.15], bidValues: [0.42, 0.45, 0.7] } }
    expect(explainBid(reviewRound(result(5), { ...position, position: { ...position.position, rival: [3, 6, 8, 10, 11, 12, 13] } }, spread), 'Pip', label)).toContain('Pip’s bid is hard to call here.')
    // Against perfect play the wording is the one from before.
    const perfect = explainBid(reviewRound(result(2), position, { ...analysis, best: [0, 0.6, 0.4], bidValues: [0.4, 0.5, 0.49], rival: undefined }), 'Mara', label)
    expect(perfect).toBe('You bid 2 on the 6 prize, giving away about 10% of your win chance. Too low: best play bids 5 or 9 here.')
  })

  it('puts odds and cards into plain words', () => {
    expect([0, 0.1, 0.2, 0.25, 0.33, 0.5, 0.66, 0.75, 0.8, 0.9, 1].map(oddsText)).toEqual([
      'almost never', 'about one time in ten', 'about one time in five', 'about one time in four', 'about one time in three', 'about half the time',
      'about two times in three', 'about three times in four', 'about four times in five', 'about nine times in ten', 'almost always',
    ])
    expect(['A', '8', '11', 'K', '9', '1'].map(aCard)).toEqual(['an A', 'an 8', 'an 11', 'a K', 'a 9', 'a 1'])
    expect([0.004, 0.137].map(lossText)).toEqual(['under 1%', 'about 14%'])
  })
})

describe('flat rounds (plan 6.15)', () => {
  const hand: Rank[] = [2, 4, 5, 7, 9, 11]
  const position: ReviewPosition = { round: 8, position: { round: 8, own: hand, rival: [1, 3, 6, 8, 10, 12], unrevealed: [3, 5, 8, 9, 12], prize: 6, carried: 0, ownScore: 20, rivalScore: 22 }, decided: false }
  const result = (bid: Rank): RoundResult => ({ round: 8, prize: 6, potValue: 6, humanBid: bid, botBid: 6, winner: bid > 6 ? 'human' : 'bot', awarded: 6, carriedAfter: 0, humanScore: 20, botScore: 28 })
  const mix = [0.1, 0.1, 0.5, 0.1, 0.1, 0.1]
  /** `values` are each card's worth against the rival's mix; perfect play can't tell the cards apart. */
  const analysis = (values: number[]): PositionAnalysis => ({
    cards: hand,
    best: hand.map(() => 1 / 6),
    bidValues: hand.map(() => 0.4),
    value: 0.4,
    source: 'network',
    rival: { cards: [1, 3, 6, 8, 10, 12], mix, bidValues: values },
  })
  /** Four of the six cards within the Best limit of the top: exactly two thirds of the hand. */
  const flat = analysis([0.5, 0.499, 0.498, 0.3, 0.5, 0.45])
  /** A round with one right answer. */
  const sharp = analysis([0.3, 0.32, 0.31, 0.5, 0.4, 0.35])

  it('counts the cards that were as good as the best one, and calls the round flat when most were', () => {
    const easy = reviewRound(result(5), position, flat)
    expect(easy).toMatchObject({ grade: 'best', options: 6, fine: 4, flat: true })
    expect(isFlatBest(easy)).toBe(true)
    expect(choiceText(easy)).toBe('4 of 6 cards fine')
    // One card fewer within the limit and the round has a real choice again.
    const three = reviewRound(result(4), position, analysis([0.5, 0.499, 0.49, 0.3, 0.5, 0.45]))
    expect(three).toMatchObject({ grade: 'best', fine: 3, flat: false })
    expect(isFlatBest(three)).toBe(false)
    expect(4 / 6).toBeGreaterThanOrEqual(FLAT_SHARE - 1e-9)
    const earned = reviewRound(result(7), position, sharp)
    expect(earned).toMatchObject({ grade: 'best', fine: 1, flat: false })
    expect(choiceText(earned)).toBe('1 of 6 cards fine')
    expect(choiceText(reviewRound(result(2), position, analysis([0.5, 0.5, 0.5, 0.5, 0.5, 0.5])))).toBe('all 6 cards fine')
  })

  it('keeps the grade of a bid that missed in a flat round', () => {
    // The 7 is one of the two cards that weren't fine; perfect play calls it sound, so it is a missed chance.
    const miss = reviewRound(result(7), position, flat)
    expect(miss).toMatchObject({ grade: 'missed', fine: 4, flat: true })
    expect(isFlatBest(miss)).toBe(false)
    expect(costliestBids([miss])).toEqual([miss])
  })

  it('measures the choice against perfect play when the rival\'s mix isn\'t known', () => {
    const unknown: PositionAnalysis = { cards: hand, best: hand.map(() => 1 / 6), bidValues: [0.4, 0.4, 0.399, 0.398, 0.2, 0.397], value: 0.4, source: 'network' }
    expect(reviewRound(result(4), position, unknown)).toMatchObject({ versus: 'perfect', grade: 'best', fine: 5, flat: true })
    expect(reviewRound(result(9), position, unknown)).toMatchObject({ versus: 'perfect', grade: 'blunder', fine: 5, flat: true })
    // Ungraded rounds offer no choice to count.
    expect(reviewRound(result(4), { ...position, decided: true }, null)).toMatchObject({ grade: 'decided', options: 6, fine: 0, flat: false })
    expect(reviewRound(result(4), { ...position, position: { ...position.position, own: [4], rival: [6] } }, null)).toMatchObject({ grade: 'forced', options: 1, fine: 0, flat: false })
  })

  it('leaves a Best in a flat round out of the headline counts', () => {
    const reviews: RoundReview[] = [
      reviewRound(result(5), position, flat),
      reviewRound({ ...result(2), round: 9 }, { ...position, round: 9 }, flat),
      reviewRound({ ...result(7), round: 10 }, { ...position, round: 10 }, flat),
      reviewRound({ ...result(7), round: 11 }, { ...position, round: 11 }, sharp),
      reviewRound({ ...result(4), round: 12 }, { ...position, round: 12, decided: true }, null),
    ]
    expect(gradeCounts(reviews)).toMatchObject({ best: 3, missed: 1, decided: 1 })
    const headline = choiceCounts(reviews)
    expect(headline.flat).toBe(2)
    expect(headline.counts).toMatchObject({ best: 1, missed: 1, decided: 1 })
    expect(choiceCounts([])).toEqual({ counts: gradeCounts([]), flat: 0 })
  })

  it('finds the flat rounds of a real match: a prize-matcher well behind against Sable has little left to choose', { timeout: 60_000 }, () => {
    // Seed 42: the player bids the prize every round and the rival one over it where it can.
    let state = startMatch(42)
    while (state.phase === 'awaiting_bid') {
      const prize = state.currentPrize!
      const over = (prize + 1) as Rank
      state = applyBidPair(state, prize, state.remainingBotBids.includes(over) ? over : Math.min(...state.remainingBotBids) as Rank)
    }
    const mixes = replayMixes(engineForModel(expert), rivalRounds(state, 2))
    const reviews = reviewPositions(state).map((entry, index) =>
      reviewRound(state.history[index], entry, needsAnalysis(entry) ? analyzePosition(expert, entry.position, mixes[index].strategy) : null))
    // Early on a few cards stand out; by the middle of a lost match nearly every card is worth the same.
    expect(reviews[0]).toMatchObject({ options: 13, flat: false })
    expect(reviews[0].fine).toBeLessThan(6)
    for (const round of [6, 7, 9]) {
      const review = reviews[round - 1]
      expect(review).toMatchObject({ grade: 'best', flat: true, fine: review.options })
    }
    const { counts, flat } = choiceCounts(reviews)
    expect(flat).toBeGreaterThanOrEqual(3)
    // Without the flat rounds the headline has no Best left to praise.
    expect(counts.best).toBeLessThan(gradeCounts(reviews).best)
    expect(counts.best + flat).toBe(gradeCounts(reviews).best)
  })
})

describe('replaying the rival (plan 6.14)', () => {
  /** Play a prize-matcher against `engine`, returning the match and the mixes the engine played. */
  function play(engine: ReturnType<typeof engineForModel>, seed: number, rounds = 13): { match: MatchState; mixes: BidMix[] } {
    const random = seeded(seed)
    let state = startMatch(seed)
    const mixes: BidMix[] = []
    while (state.phase === 'awaiting_bid' && state.history.length < rounds) {
      const mix = engine.distribution(encodeBotObservation(state, 2), state.remainingBotBids)
      mixes.push(mix)
      state = applyBidPair(state, nearest(state.remainingHumanBids, state.currentPrize!), sampleStrategy(mix.cards, mix.strategy, random))
    }
    return { match: state, mixes }
  }

  it('gives the bot\'s view of every round played', () => {
    const { match } = play(createEngine(new TextEncoder().encode(beginnerText).buffer as ArrayBuffer), 5)
    const rounds = rivalRounds(match, 2)
    expect(rounds).toHaveLength(13)
    let state = startMatch(5)
    rounds.forEach((round, index) => {
      expect(round.observation).toEqual(Array.from(encodeBotObservation(state, 2)))
      expect(round.legalRanks).toEqual(state.remainingBotBids)
      state = applyBidPair(state, match.history[index].humanBid, match.history[index].botBid)
    })
  })

  it('reproduces the mixes the Expert played, without touching the engine that is playing', { timeout: 60_000 }, () => {
    const engine = engineForModel(expert)
    expect(engine.stateful).toBe(true)
    const { match, mixes } = play(engine, 21, 7)
    // Replay the first seven rounds in the middle of the match, then play on.
    const replayed = replayMixes(engine, rivalRounds(match, 2))
    expect(replayed).toHaveLength(7)
    replayed.forEach((mix, index) => {
      expect(mix.cards).toEqual(mixes[index].cards)
      expect(Array.from(mix.strategy)).toEqual(Array.from(mixes[index].strategy))
    })
    const next = engine.distribution(encodeBotObservation(match, 2), match.remainingBotBids)
    // An engine that has seen none of the match starts over from its prior, and bids differently by now.
    const cold = engine.fresh().distribution(encodeBotObservation(match, 2), match.remainingBotBids)
    expect(Array.from(cold.strategy)).not.toEqual(Array.from(next.strategy))
    // One that follows the rounds played picks the reading up again (a resumed match).
    const resumed = engine.fresh()
    followRounds(resumed, rivalRounds(match, 2))
    expect(Array.from(resumed.distribution(encodeBotObservation(match, 2), match.remainingBotBids).strategy)).toEqual(Array.from(next.strategy))
  })

  it('keeps no match state in the lower tiers', () => {
    const pip = createEngine(new TextEncoder().encode(beginnerText).buffer as ArrayBuffer)
    const mara = createEngine(skilledBytes.buffer.slice(skilledBytes.byteOffset, skilledBytes.byteOffset + skilledBytes.byteLength) as ArrayBuffer)
    for (const engine of [pip, mara]) {
      expect(engine.stateful).toBe(false)
      expect(engine.fresh()).toBe(engine)
      const { match, mixes } = play(engine, 8)
      replayMixes(engine, rivalRounds(match, 2)).forEach((mix, index) => expect(Array.from(mix.strategy)).toEqual(Array.from(mixes[index].strategy)))
      // Each mix is a distribution over the bot's hand, and `choose` draws from it.
      mixes.forEach((mix) => expect(sum(Array.from(mix.strategy))).toBeCloseTo(1, 9))
    }
  })

  it('replays Echo from what it had learned when the match began', { timeout: 60_000 }, () => {
    const echo = createEngine(expertBuffer(), 'adaptive')
    expect(echo).toBeInstanceOf(AdaptiveEngine)
    // Two earlier prize-matching matches are the lesson.
    const earlier = [3, 4].map((seed) => {
      const { match } = play(engineForModel(expert), seed)
      return { seed, bids: match.history.map((round) => [round.humanBid, round.botBid] as const) }
    })
    const lesson = playerBids(earlier)
    ;(echo as AdaptiveEngine).learn(lesson)
    const { match, mixes } = play(echo, 21, 6)
    const replayed = replayMixes(echo, rivalRounds(match, 2), lesson)
    replayed.forEach((mix, index) => expect(Array.from(mix.strategy)).toEqual(Array.from(mixes[index].strategy)))
    // Without the lesson the replay is the plain Expert's, which has not read the player yet.
    const unlearned = replayMixes(echo, rivalRounds(match, 2))
    expect(unlearned.some((mix, index) => Array.from(mix.strategy).some((weight, card) => Math.abs(weight - mixes[index].strategy[card]) > 1e-6))).toBe(true)
  })
})

describe('reviewing a variant against its own tiers (plan 6.14)', () => {
  it('replays a 7-card open-hand, ties-discard match through that folder\'s tiers and grades against their mixes', { timeout: 60_000 }, () => {
    const folder = resolve(__dirname, '../../public/models/quick7-discard-open')
    const manifest = JSON.parse(readFileSync(resolve(folder, 'manifest.json'), 'utf8')) as { models: { difficulty: string; file: string; observationVersion: 2 | 3 }[] }
    const load = (tier: string) => {
      const entry = manifest.models.find((model) => model.difficulty === tier)!
      const file = readFileSync(resolve(folder, entry.file))
      return { engine: createEngine(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer, undefined, 7, 'discard', 'open'), version: entry.observationVersion }
    }
    const coach = load('expert').engine.searchModel!
    for (const tier of ['beginner', 'expert']) {
      const { engine, version } = load(tier)
      const random = seeded(4)
      let state = startMatch(31, 7, 'discard', 'open')
      const played: BidMix[] = []
      while (state.phase === 'awaiting_bid') {
        const mix = engine.distribution(encodeBotObservation(state, version), state.remainingBotBids)
        played.push(mix)
        state = applyBidPair(state, nearest(state.remainingHumanBids, state.currentPrize!), sampleStrategy(mix.cards, mix.strategy, random))
      }
      const mixes = replayMixes(engine, rivalRounds(state, version))
      expect(mixes).toHaveLength(7)
      mixes.forEach((mix, index) => expect(Array.from(mix.strategy)).toEqual(Array.from(played[index].strategy)))
      const reviews = reviewPositions(state).map((entry, index) =>
        reviewRound(state.history[index], entry, needsAnalysis(entry) ? analyzePosition(coach, entry.position, mixes[index].strategy) : null))
      const graded = reviews.filter((review) => review.versus !== null)
      expect(graded.length).toBeGreaterThan(0)
      for (const review of graded) {
        expect(review.versus).toBe('rival')
        expect(review.loss).toBeGreaterThanOrEqual(0)
        expect(review.loss).toBeLessThanOrEqual(1)
        expect(review.read).not.toBeNull()
      }
    }
  })
})

describe('the calibration simulation (plan 6.14)', () => {
  const models: Models = {
    beginner: beginnerText,
    casual: casualBytes.toString('base64'),
    skilled: skilledBytes.toString('base64'),
    expert: bytes.toString('base64'),
  }

  it('grades a best reply to the rival\'s mix Best, every time', { timeout: 60_000 }, () => {
    for (const rival of ['beginner', 'skilled'] as const) {
      const games = simulate(models, rival, 'best-reply', 2, 7)
      expect(games).toHaveLength(2)
      for (const game of games) {
        expect(game.bids.length).toBeGreaterThan(0)
        expect(game.replayDrift).toBe(0)
        for (const bid of game.bids) expect(bid.grade).toBe('best')
      }
    }
  })

  it('finds what a prize-matcher gives away against Mara, which perfect play cannot see', { timeout: 60_000 }, () => {
    const bids = simulate(models, 'skilled', 'match-prize', 3, 7).flatMap((game) => game.bids)
    const costly = bids.filter((bid) => isCostly(bid.grade)).length
    const perfectCostly = bids.filter((bid) => isCostly(bid.perfectGrade)).length
    expect(costly / bids.length).toBeGreaterThan(0.3)
    expect(perfectCostly).toBeLessThan(costly)
    for (const bid of bids) if (bid.grade === 'missed') expect(bid.perfectLoss).toBeLessThan(SOUND_LIMIT)
  })

  it('knows its styles and rivals', () => {
    expect(Object.keys(STYLES)).toEqual(['random', 'match-prize', 'match-prize+1', 'equilibrium', 'best-reply'])
    expect(RIVALS).toEqual(['beginner', 'casual', 'skilled', 'expert', 'echo'])
    expect(() => simulate(models, 'skilled', 'nobody', 1, 1)).toThrow(/Unknown style/)
  })
})

describe('a friend match whose prizes were drawn', () => {
  it('is reviewed on the prizes that were played for, not on its seed’s order', () => {
    const prizes: Rank[] = [3, 7, 1, 6, 2, 5, 4]
    let match = startDrawnMatch(42, prizes[0], 7)
    for (const card of [2, 7, 1, 6, 3, 5, 4] as const) match = applyBidPair(match, card, (8 - card) as Rank, prizes[match.round])
    const positions = reviewPositions(match)
    expect(positions.map(({ position }) => position.prize)).toEqual(prizes)
    expect(positions[2].position.unrevealed).toEqual([2, 4, 5, 6])
    expect(rivalRounds(match, 2)).toHaveLength(7)
  })
})
