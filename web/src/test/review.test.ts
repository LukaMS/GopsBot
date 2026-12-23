import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { analyzeBid, analyzePosition, coachPayoff, kindestValue, type BidAnalysis, type Evidence, type PositionAnalysis } from '../bot/analysis'
import { createEngine, engineForModel, followRounds } from '../bot/engines'
import { solveMatrixGame } from '../bot/matrixGame'
import { parseMlp } from '../bot/mlp'
import { sampleStrategy, searchStrategy, type SearchPosition } from '../bot/search'
import { applyBidPair, startDrawnMatch, startMatch, type MatchState, type Rank, type RoundResult } from '../game/engine'
import { encodeBotObservation } from '../game/observation'
import {
  bidErrors,
  GRADE_LIMITS,
  gradeCounts,
  gradeFor,
  missedReads,
  needsAnalysis,
  playerPosition,
  readPattern,
  reviewPositions,
  reviewRound,
  rivalRounds,
  suggestedBids,
  type ReviewPosition,
  type RoundReview,
} from '../game/review'
import { aCard, chanceText, explainBid, explainRead, oddsText, patternText } from '../game/reviewText'
import { check, RIVALS, simulate, STYLES, type Models } from '../../scripts/coach-sim'

const file = (name: string) => readFileSync(resolve(__dirname, '../../public/models', name))
const model = (name: string) => {
  const bytes = file(name)
  return parseMlp(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
}
const expert = model('expert-v2.gmlp')
const beginnerText = file('beginner-v2.json').toString('utf8')
const label = (rank: Rank) => ({ 1: 'A', 11: 'J', 12: 'Q', 13: 'K' } as Record<number, string>)[rank] ?? String(rank)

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

describe('best play, for the hints', () => {
  it('reads round 1 from the shipped matrices and agrees with the bot\'s openings', () => {
    const position = playerPosition(startMatch(42))
    const analysis = analyzePosition(expert, position)
    expect(analysis.source).toBe('opening')
    expectConsistent(analysis, position)
    const opening = searchStrategy(expert, position)
    analysis.best.forEach((weight, index) => expect(weight).toBeCloseTo(opening.strategy[index], 1))
  })

  it('uses the network in the first rounds and solves the last seven exactly', () => {
    let state = startMatch(7)
    const sources: string[] = []
    while (state.remainingHumanBids.length > 1) {
      const position = playerPosition(state)
      const analysis = analyzePosition(expert, position)
      expectConsistent(analysis, position)
      sources.push(analysis.source)
      // Both sides play the lowest card, so every round ties and the pot keeps growing.
      state = applyBidPair(state, state.remainingHumanBids[0], state.remainingBotBids[0])
    }
    expect(sources).toEqual(['opening', ...Array(5).fill('network'), ...Array(6).fill('exact')])
  })

  it('gives both seats the same game', () => {
    let state = startMatch(5)
    state = applyBidPair(state, 9, 4)
    const mine = playerPosition(state)
    const theirs: SearchPosition = { ...mine, own: mine.rival, rival: mine.own, ownScore: mine.rivalScore, rivalScore: mine.ownScore }
    const [a, b] = [coachPayoff(expert, mine).matrix, coachPayoff(expert, theirs).matrix]
    a.forEach((row, i) => row.forEach((value, j) => expect(value).toBeCloseTo(-b[j][i], 9)))
  })

  it('solves an open-order match exactly from nine cards', () => {
    const open = model('open/expert-v2o.gmlp')
    let state = startMatch(3, 13, 'carry', 'open')
    const sources: string[] = []
    while (state.remainingHumanBids.length > 1) {
      sources.push(analyzePosition(open, playerPosition(state)).source)
      state = applyBidPair(state, state.remainingHumanBids[0], state.remainingBotBids.at(-1)!)
    }
    expect(sources.slice(-8)).toEqual(Array(8).fill('exact'))
    expect(sources.slice(0, 4)).not.toContain('exact')
  })

  it('needs a search model', () => {
    expect(() => analyzePosition(model('casual-v2.gmlp'), playerPosition(startMatch(1)))).toThrow(/search model/)
  })
})

describe('the kindest perfect rival', () => {
  it('finds the perfect mix that suits a bid best', () => {
    // The rival's two columns are equally good against rows 1 and 2, so every mix of them is perfect.
    // Row 3 is worth 0 against the first column and -1 against the second.
    const game = [[0, 0], [0, 0], [0, -1]]
    const square = game.map((row) => [...row, 5])
    expect(solveMatrixGame(square).value).toBeCloseTo(0, 9)
    expect(kindestValue(square, 2, 1e-6)).toBeCloseTo(0, 3)
  })

  it('never makes a bid worth more than the limit, nor less than against the solver\'s own mix', () => {
    let state = startMatch(11)
    for (const [mine, theirs] of [[9, 3], [2, 12], [13, 5]] as const) state = applyBidPair(state, mine, theirs)
    const { matrix } = coachPayoff(expert, playerPosition(state))
    const { value, column } = solveMatrixGame(matrix)
    matrix.forEach((row, index) => {
      const kindest = kindestValue(matrix, index, value + 0.01)
      expect(kindest).toBeLessThanOrEqual(value + 0.01 + 1e-9)
      expect(kindest).toBeGreaterThanOrEqual(row.reduce((total, entry, j) => total + entry * column[j], 0) - 1e-6)
    })
  })
})

describe('judging a bid', () => {
  it('calls an Ace thrown at the last big pot a blunder', () => {
    // Two cards each: the King prize is up now and the 2 after it. Bidding the Ace hands over the King.
    const position: SearchPosition = { round: 12, own: [1, 13], rival: [6, 12], unrevealed: [2], prize: 13, carried: 0, ownScore: 38, rivalScore: 38 }
    const review = reviewRound(
      { round: 12, prize: 13, potValue: 13, humanBid: 1, botBid: 12, winner: 'bot', awarded: 13, carriedAfter: 0, humanScore: 38, botScore: 51 },
      { round: 12, position, decided: false },
      analyzeBid(expert, position, 1, 12),
    )
    expect(review.grade).toBe('blunder')
    expect(review.loss).toBeGreaterThan(0.4)
    expect(review.error).toMatchObject({ better: 13, bidTakes: 0, betterTakes: 1 })
  })

  it('doesn\'t look at the bid the rival was about to make', () => {
    const position = playerPosition(applyBidPair(startMatch(8), 5, 9))
    const [low, high] = [1, 13].map((answer) => analyzeBid(expert, position, 6, answer as Rank))
    expect({ ...low, evidence: null }).toEqual({ ...high, evidence: null })
    expect(low.evidence.rival).not.toEqual(high.evidence.rival)
    expect(low.evidence.player).toEqual(high.evidence.player)
  })

  it('learns from the rounds before what to expect of both players', () => {
    let state = startMatch(12)
    let evidence: Evidence | undefined
    let last: BidAnalysis | undefined
    while (state.round <= 6) {
      const bid = nearest(state.remainingHumanBids, state.currentPrize!)
      const answer = nearest(state.remainingBotBids, state.currentPrize!)
      last = analyzeBid(expert, playerPosition(state), bid, answer, evidence)
      evidence = last.evidence
      if (state.round >= 4) {
        expect(last.guess).toBe(bid)
        expect(last.rivalCards[last.rivalMix.indexOf(Math.max(...last.rivalMix))]).toBe(answer)
      }
      state = applyBidPair(state, bid, answer)
    }
    expect(sum(last!.rivalMix)).toBeCloseTo(1, 9)
  })

  it.each(['quick7', 'quick9', 'discard', 'open', 'discard-open', 'quick7-discard', 'quick7-open', 'quick7-discard-open', 'quick9-discard', 'quick9-open', 'quick9-discard-open'])('reviews a %s match with that deal\'s own model', (folder) => {
    const deck = folder.startsWith('quick7') ? 7 : folder.startsWith('quick9') ? 9 : 13
    const { models } = JSON.parse(file(`${folder}/manifest.json`).toString('utf8')) as { models: { difficulty: string; file: string }[] }
    const coach = model(`${folder}/${models.find((entry) => entry.difficulty === 'expert')!.file}`)
    let state = startMatch(6, deck, folder.includes('discard') ? 'discard' : 'carry', folder.includes('open') ? 'open' : 'hidden')
    let evidence: Evidence | undefined
    for (let played = 0; played < 3; played += 1) {
      const [bid, answer] = [nearest(state.remainingHumanBids, state.currentPrize!), nearest(state.remainingBotBids, state.currentPrize! + 1)]
      const judged = analyzeBid(coach, playerPosition(state), bid, answer, evidence)
      evidence = judged.evidence
      for (const chance of [judged.perfect.better, judged.perfect.bid, judged.expected.better, judged.expected.bid, judged.replyChance]) {
        expect(chance).toBeGreaterThanOrEqual(0)
        expect(chance).toBeLessThanOrEqual(1)
      }
      expect(judged.replyChance).toBeGreaterThanOrEqual(judged.expected.bid)
      state = applyBidPair(state, bid, answer)
    }
  })

  it('refuses bids that aren\'t in the hands', () => {
    const position = playerPosition(applyBidPair(startMatch(8), 5, 9))
    expect(() => analyzeBid(expert, position, 5, 1)).toThrow(/not in the position/)
  })
})

/** An analysis with these numbers; the rival is sure to bid `expected`. */
function analysis(changes: Partial<BidAnalysis> = {}, expected: Rank = 8): BidAnalysis {
  const pair = { better: 0.5, bid: 0.5 }
  return {
    source: 'exact', better: 9, perfect: pair, expected: pair, reply: 9, replyChance: 0.5, guess: 2, follows: 1,
    rivalCards: [3, expected], rivalMix: [0, 1], evidence: { rival: [], player: [] }, ...changes,
  }
}
const round = (number: number, humanBid: Rank = 4): RoundResult => ({ round: number, prize: 9, potValue: 9, humanBid, botBid: 8, winner: 'bot', awarded: 9, carriedAfter: 0, humanScore: 0, botScore: 9 })
const open = (number: number): ReviewPosition => ({ round: number, decided: false, position: { round: number, own: [2, 4, 9, 12], rival: [3, 8, 11, 13], unrevealed: [1, 5, 6], prize: 9, carried: 0, ownScore: 0, rivalScore: 0 } })
const graded = (number: number, changes: Partial<BidAnalysis>, bid?: Rank): RoundReview => reviewRound(round(number, bid), open(number), analysis(changes))

describe('the review', () => {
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

  it('grades a real match, and explains every error', () => {
    const match = playedMatch()
    let evidence: Evidence | undefined
    const reviews = reviewPositions(match).map((entry, index) => {
      const played = match.history[index]
      const judged = needsAnalysis(entry) ? analyzeBid(expert, entry.position, played.humanBid, played.botBid, evidence) : null
      evidence = judged?.evidence ?? evidence
      return reviewRound(played, entry, judged)
    })
    expect(reviews.at(-1)?.grade).toBe('forced')
    expect(sum(Object.values(gradeCounts(reviews)))).toBe(13)
    const errors = bidErrors(reviews)
    expect(errors.length).toBeGreaterThan(0)
    for (let i = 1; i < errors.length; i += 1) expect(errors[i - 1].loss).toBeGreaterThanOrEqual(errors[i].loss)
    for (const { loss, bid, error, missed } of errors) {
      expect(loss).toBeGreaterThanOrEqual(GRADE_LIMITS.inaccuracy)
      expect(error.from - error.to).toBeCloseTo(loss, 9)
      expect(error.better).not.toBe(bid)
      expect(missed).toBeNull()
    }
  })

  it('leaves rounds after the result was settled ungraded', () => {
    // Seed 42: winning the first seven rounds clinches the match (as in the e2e "Finish now" test).
    let state = startMatch(42)
    ;[7, 1, 2, 3, 4, 5, 6].forEach((bot, index) => { state = applyBidPair(state, 13 - index, bot) })
    while (state.phase === 'awaiting_bid') state = applyBidPair(state, state.remainingHumanBids[0], state.remainingBotBids[0])
    const positions = reviewPositions(state)
    expect(positions.map((entry) => entry.decided)).toEqual([...Array(7).fill(false), ...Array(6).fill(true)])
    expect(reviewRound(state.history[9], positions[9], null)).toMatchObject({ grade: 'decided', loss: 0, error: null, missed: null, guessed: null })
  })

  it('maps what a bid gave away to grades at the published limits', () => {
    expect([0, 0.029, 0.03, 0.059, 0.06, 0.119, 0.12, 0.5].map(gradeFor)).toEqual(['good', 'good', 'inaccuracy', 'inaccuracy', 'mistake', 'mistake', 'blunder', 'blunder'])
  })

  it('needs both measures to call a bid an error, and shows the kinder one', () => {
    const bad = { better: 0.6, bid: 0.4 }
    const fine = { better: 0.6, bid: 0.59 }
    expect(graded(2, { perfect: bad, expected: fine }).grade).toBe('good')
    expect(graded(2, { perfect: fine, expected: bad }).grade).toBe('good')
    const both = graded(2, { perfect: bad, expected: { better: 0.7, bid: 0.62 } })
    expect(both).toMatchObject({ grade: 'mistake', error: { better: 9, from: 0.7, to: 0.62, expected: [8], betterTakes: 1, bidTakes: 0 } })
    // A bid that did better than the coach's card against this rival gave nothing away.
    expect(graded(2, { perfect: bad, expected: { better: 0.5, bid: 0.6 } }).loss).toBe(0)
  })

  it('names a missed read from round 4 on, only for a good bid and a clear gain', () => {
    const missed = { reply: 9 as Rank, replyChance: 0.57 }
    expect(graded(3, missed).missed).toBeNull()
    expect(graded(4, missed).missed).toMatchObject({ card: 9, from: 0.5, to: 0.57, expected: 8 })
    expect(graded(4, { ...missed, replyChance: 0.55 }).missed).toBeNull()
    // Nobody could guess a rival who might bid either card.
    expect(graded(4, { ...missed, rivalCards: [3, 8, 11], rivalMix: [0.3, 0.4, 0.3] }).missed).toBeNull()
    const bad = { better: 0.6, bid: 0.4 }
    expect(graded(4, { ...missed, perfect: bad, expected: bad }).missed).toBeNull()
    const reviews = [0.57, 0.7, 0.6, 0.65].map((replyChance, index) => graded(4 + index, { reply: 9, replyChance }))
    expect(missedReads(reviews).map((review) => review.round)).toEqual([5, 6, 7])
  })

  it('counts how often the card could be guessed', () => {
    const match = (hits: number, total: number) => Array.from({ length: total + 1 }, (_, index) => graded(index + 1, { guess: index > 0 && index <= hits ? 4 : 2 }))
    // Round 1 has no bids before it, and a few rounds say nothing.
    expect(readPattern(match(3, 3))).toBeNull()
    expect(readPattern(match(4, 10))).toEqual({ guessed: 4, rounds: 10, easy: true, nearPrize: 0, bids: 11 })
    expect(readPattern(match(3, 10))?.easy).toBe(false)
    // Cards that don't follow the prizes were guessed by luck.
    expect(readPattern(match(8, 10).map((review) => ({ ...review, follows: 0.5 })))?.easy).toBe(false)
  })

  it('names the likeliest bids of a mix, or the single likeliest of a thin one', () => {
    const analysis = (best: number[]): PositionAnalysis => ({ cards: [2, 5, 7, 9] as Rank[], best, bidValues: [0.5, 0.5, 0.5, 0.5], value: 0.5, source: 'network' })
    expect(suggestedBids(analysis([0.05, 0.6, 0.3, 0.05])).map((option) => option.rank)).toEqual([5, 7])
    expect(suggestedBids(analysis([0.25, 0.25, 0.25, 0.25])).map((option) => option.rank)).toEqual([2, 5, 7])
    expect(suggestedBids(analysis([0.09, 0.08, 0.08, 0.75])).map((option) => option.rank)).toEqual([9])
    expect(suggestedBids({ ...analysis([0.09, 0.09, 0.09, 0.09]), best: [0.09, 0.09, 0.09, 0.09] }).map((option) => option.rank)).toEqual([2])
  })

  it('needs an analysis for a graded round', () => {
    expect(() => reviewRound(round(1), open(1), null)).toThrow(/no analysis/)
  })
})

describe('the words of the review', () => {
  const error = (changes: object, bid: Rank = 4) => {
    const review = graded(5, { perfect: { better: 0.62, bid: 0.48 }, expected: { better: 0.62, bid: 0.48 } }, bid)
    return { ...review, error: { ...review.error!, ...changes } }
  }

  it('says what an error cost, which card was better, and why', () => {
    expect(explainBid(error({ better: 12 }), 'Pip', label)).toBe('You bid 4 on the 9 prize, and your chance to win went from 62% to 48%. A Q was better: it takes this prize almost always, the 4 almost never. Pip was likely to bid 8.')
    expect(explainBid(error({ better: 2, bidTakes: 0.6, betterTakes: 0.5, expected: [] }), 'Pip', label)).toContain('A 2 was better: it takes this prize about as often and saves the 4 for later.')
    expect(explainBid(error({ better: 2, bidTakes: 1, betterTakes: 0.2 }), 'Pip', label)).toContain('it takes this prize less often, but the 4 is worth more later.')
    expect(explainBid(error({ better: 5, bidTakes: 0.5, betterTakes: 0.52 }), 'Pip', label)).toContain('it takes this prize a little more often, and the 4 is worth keeping.')
  })

  it('tells a friend\'s errors from their side of the table', () => {
    expect(explainBid(error({ better: 11, expected: [7, 8, 11] }), null, label, 'Ben')).toMatch(/^Ben bid 4 on the 9 prize, and their chance .* You were likely to bid 7, 8 or J\.$/)
  })

  it('says what a read would have been worth', () => {
    const review = graded(6, { reply: 11, replyChance: 0.58 })
    expect(explainRead({ ...review, missed: review.missed! }, 'Mara', label)).toBe('Mara was likely to bid 8. A J instead of the 4 would have raised your chance to win from 50% to 58%.')
  })

  it('says how easy the player was to read, and what to do', () => {
    const pattern = { guessed: 7, rounds: 11, easy: true, nearPrize: 9, bids: 12 }
    expect(patternText(pattern)).toEqual({ headline: 'You were easy to read.', detail: 'Going by the bids before it, your card could be guessed in 7 of 11 rounds. 9 of the 12 bids were within one of the prize. Now and then, bid well above or below the prize.' })
    expect(patternText({ ...pattern, nearPrize: 3 }).detail).toContain('It followed the prize too closely: vary your bids more.')
    expect(patternText({ ...pattern, guessed: 3, easy: false }, 'Ben')).toEqual({ headline: 'Ben was hard to read.', detail: 'Going by the bids before it, their card could be guessed in 3 of 11 rounds.' })
  })

  it('puts chances, odds and cards into plain words', () => {
    expect([0, 0.004, 0.483, 0.995, 1].map(chanceText)).toEqual(['0%', 'under 1%', '48%', 'over 99%', '100%'])
    expect([0.01, 0.1, 0.5, 0.75, 0.99].map(oddsText)).toEqual(['almost never', 'about one time in ten', 'about half the time', 'about three times in four', 'almost always'])
    expect(['8', 'A', '11', 'K', '9'].map(aCard)).toEqual(['an 8', 'an A', 'an 11', 'a K', 'a 9'])
  })
})

describe('bringing a rival up to date', () => {
  function play(engine: ReturnType<typeof engineForModel>, seed: number, rounds = 13): { match: MatchState } {
    const random = seeded(seed)
    let state = startMatch(seed)
    while (state.phase === 'awaiting_bid' && state.history.length < rounds) {
      const mix = engine.distribution(encodeBotObservation(state, 2), state.remainingBotBids)
      state = applyBidPair(state, nearest(state.remainingHumanBids, state.currentPrize!), sampleStrategy(mix.cards, mix.strategy, random))
    }
    return { match: state }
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

  it('lets Sable pick up a resumed match where it was', { timeout: 60_000 }, () => {
    const engine = engineForModel(expert)
    expect(engine.stateful).toBe(true)
    const { match } = play(engine, 21, 7)
    const bid = (from: typeof engine) => Array.from(from.distribution(encodeBotObservation(match, 2), match.remainingBotBids).strategy)
    const next = bid(engine)
    // An engine that has seen none of the match bids differently by now.
    expect(bid(engineForModel(expert))).not.toEqual(next)
    const resumed = engineForModel(expert)
    followRounds(resumed, rivalRounds(match, 2))
    expect(bid(resumed)).toEqual(next)
  })
})

describe('the calibration', () => {
  const models: Models = {
    beginner: beginnerText,
    casual: file('casual-v2.gmlp').toString('base64'),
    skilled: file('skilled-v2.gmlp').toString('base64'),
    expert: file('expert-v2.gmlp').toString('base64'),
  }

  it('never blames best play, and tells a prize-matcher they are easy to read', { timeout: 60_000 }, () => {
    const best = simulate(models, 'skilled', 'best play', 2, 1).flatMap((sample) => sample.bids)
    expect(best.length).toBeGreaterThan(10)
    expect(best.every((bid) => bid.grade === 'good')).toBe(true)
    const matcher = simulate(models, 'skilled', 'match the prize', 2, 1)
    expect(matcher.every((sample) => sample.pattern?.easy)).toBe(true)
  })

  it('compares the network\'s numbers with exact ones', { timeout: 60_000 }, () => {
    const [hand] = check(models, 5, 0.001, 1)
    expect(hand).toHaveLength(5)
    expect(sum(hand.map((bid) => bid.best))).toBeCloseTo(1, 6)
  })

  it('knows its players and rivals', () => {
    expect(Object.keys(STYLES)).toEqual(['best play', 'strong', 'loose', 'match the prize', 'random'])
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
