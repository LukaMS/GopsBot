import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AdaptiveEngine, createEngine, engineForModel, replayMixes, type TierEngine } from '../bot/engines'
import { HYPOTHESIS_FAMILIES, OpponentModel, type Belief } from '../bot/exploit'
import { parseMlp } from '../bot/mlp'
import { sampleStrategy } from '../bot/search'
import { applyBidPair, startMatch, type MatchState, type Rank } from '../game/engine'
import { playerBids } from '../game/habits'
import { encodeBotObservation } from '../game/observation'
import { READ_KINDS, READ_SHARE, readPlayer, readShares, type PlayerRead } from '../game/readability'
import { rivalRounds } from '../game/review'
import { readabilityText } from '../game/reviewText'

const bytes = readFileSync(resolve(__dirname, '../../public/models/expert-v2.gmlp'))
const expertBuffer = () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
const expert = parseMlp(expertBuffer())
const skilledBytes = readFileSync(resolve(__dirname, '../../public/models/skilled-v2.gmlp'))

/** A seeded stream for the bot's draws and the random bidder. */
function seeded(seed: number): () => number {
  let value = seed >>> 0
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0
    return value / 4294967296
  }
}

type Style = (state: MatchState, random: () => number) => Rank
/** The prize itself: a strict prize-matcher always still holds it. */
const matchPrize: Style = (state) => state.currentPrize!
const anyCard: Style = (state, random) => state.remainingHumanBids[Math.floor(random() * state.remainingHumanBids.length)]

/** Play `style` against `engine` and return the finished match. */
function play(engine: TierEngine, seed: number, style: Style): MatchState {
  const botRandom = seeded(seed)
  const playerRandom = seeded(seed ^ 0x5eed)
  let state = startMatch(seed)
  while (state.phase === 'awaiting_bid') {
    const mix = engine.distribution(encodeBotObservation(state, 2), state.remainingBotBids)
    state = applyBidPair(state, style(state, playerRandom), sampleStrategy(mix.cards, mix.strategy, botRandom))
  }
  return state
}

/** The beliefs the coach's replay returns for a match, or null when the rival keeps no model. */
function beliefsOf(engine: TierEngine, match: MatchState, lesson: ReturnType<typeof playerBids> = []): Belief[] | null {
  const mixes = replayMixes(engine, rivalRounds(match, 2), lesson)
  return mixes.every((mix) => mix.belief) ? mixes.map((mix) => mix.belief!) : null
}

const belief = (value: number, rank: number, uniform: number, equilibrium: number, habit = 0): Belief => ({ value, rank, uniform, equilibrium, habit })

describe('the opponent model\'s belief (plan 6.15)', () => {
  it('sums the posterior by family, starting from the file\'s priors', () => {
    const exploit = expert.header.search!.exploit!
    const model = new OpponentModel(exploit.hypotheses, exploit.lapse)
    const prior = model.belief()
    expect(Object.keys(prior).sort()).toEqual([...HYPOTHESIS_FAMILIES].sort())
    // 81 face-value matchers, 9 rank matchers, a uniform bidder and the equilibrium.
    expect(prior.value).toBeCloseTo(0.45, 9)
    expect(prior.rank).toBeCloseTo(0.15, 9)
    expect(prior.uniform).toBeCloseTo(0.1, 9)
    expect(prior.equilibrium).toBeCloseTo(0.3, 9)
    expect(prior.habit).toBe(0)
    // A bid on the prize itself moves weight to the matchers.
    const cards = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]
    const predictions = model.predict(cards, 7, 0, 7, new Float64Array(13).fill(1 / 13), cards.filter((card) => card !== 7))
    model.observe(predictions, 6)
    const after = model.belief()
    expect(after.value + after.rank).toBeGreaterThan(prior.value + prior.rank)
    expect(Object.values(after).reduce((sum, share) => sum + share, 0)).toBeCloseTo(1, 9)
    // Echo's learned hypotheses are their own family.
    const extra = { predict: () => new Float64Array(13).fill(1 / 13) }
    const priors = [...exploit.hypotheses.map((hypothesis) => hypothesis.prior), 0.25]
    expect(new OpponentModel(exploit.hypotheses, exploit.lapse, [extra], priors).belief().habit).toBeCloseTo(0.2, 9)
  })

  it('comes with every mix of the Expert and Echo, and with none of a lower tier\'s', { timeout: 60_000 }, () => {
    const sable = engineForModel(expert)
    const first = sable.distribution(encodeBotObservation(startMatch(3), 2), startMatch(3).remainingBotBids)
    // Round 1 is the prior: nothing has been seen of the player yet.
    expect(first.belief!.equilibrium).toBeCloseTo(0.3, 9)
    expect(readShares(first.belief!).matcher).toBeCloseTo(0.6, 9)
    const mara = createEngine(skilledBytes.buffer.slice(skilledBytes.byteOffset, skilledBytes.byteOffset + skilledBytes.byteLength) as ArrayBuffer)
    const match = play(mara, 8, matchPrize)
    expect(beliefsOf(mara, match)).toBeNull()
    expect(readPlayer(null, match)).toBeNull()
  })
})

describe('what the model made of the player (plan 6.15)', () => {
  /** A 13-round match of strict prize-matching against a rival that bids one over where it can. */
  function fixedMatch(rounds = 13): MatchState {
    let state = startMatch(42)
    while (state.phase === 'awaiting_bid' && state.history.length < rounds) {
      const over = (state.currentPrize! + 1) as Rank
      state = applyBidPair(state, state.currentPrize!, state.remainingBotBids.includes(over) ? over : (Math.min(...state.remainingBotBids) as Rank))
    }
    return state
  }

  it('folds the two kinds of prize-matcher into one', () => {
    expect(readShares(belief(0.5, 0.2, 0.05, 0.15, 0.1))).toEqual({ matcher: 0.7, random: 0.05, balanced: 0.15, habit: 0.1 })
    expect(READ_KINDS).toEqual(['matcher', 'random', 'balanced', 'habit'])
  })

  it('names the read and the round from which it held to the end', () => {
    const match = fixedMatch()
    const prior = belief(0.45, 0.15, 0.1, 0.3)
    const sure = belief(0.7, 0.25, 0.01, 0.04)
    // Sure at round 3, not at round 4, then sure from round 5 on: the read dates from round 5.
    const beliefs = [prior, belief(0.6, 0.2, 0.05, 0.15), sure, belief(0.6, 0.25, 0.05, 0.1), ...Array<Belief>(9).fill(sure)]
    expect(readPlayer(beliefs, match)).toEqual({ kind: 'matcher', round: 5, leaning: 'matcher', share: 0.95, bids: 12, nearPrize: 12 })
    // Exactly at the limit counts.
    const edge = [...beliefs.slice(0, 12), belief(0.5, 0.4, 0.05, 0.05)]
    expect(readPlayer(edge, match)?.kind).toBe('matcher')
    expect(READ_SHARE).toBe(0.9)
  })

  it('reports no read when the model wasn\'t sure at its last bid', () => {
    const match = fixedMatch()
    const sure = belief(0.7, 0.25, 0.01, 0.04)
    const split = belief(0.3, 0.1, 0.45, 0.15)
    const read = readPlayer([...Array<Belief>(12).fill(sure), split], match)
    expect(read).toMatchObject({ kind: null, round: null, leaning: 'random', share: 0.45 })
    // Without a belief for every round played there is nothing to report.
    expect(readPlayer([], match)).toBeNull()
    expect(readPlayer([sure], match)).toBeNull()
  })

  it('reads a model that came into the match sure (Echo) as from round 1', () => {
    const known = belief(0.02, 0.01, 0.01, 0.01, 0.95)
    expect(readPlayer(Array<Belief>(13).fill(known), fixedMatch())).toMatchObject({ kind: 'habit', round: 1, share: 0.95 })
  })

  it('counts the bids with a choice of card that were within one of the prize', () => {
    // Seed 42 deals 3, 12, 1, 11, ... The player bids 13, 12, 11, 10: the 12 (on the 12) and the 10 (on the 11) are near their prize.
    let state = startMatch(42)
    expect(state.currentPrize).toBe(3)
    ;([[13, 1], [12, 2], [11, 3], [10, 4]] as [Rank, Rank][]).forEach(([human, bot]) => { state = applyBidPair(state, human, bot) })
    const read = readPlayer(Array<Belief>(4).fill(belief(0.45, 0.15, 0.1, 0.3)), state)
    expect(read).toMatchObject({ kind: null, leaning: 'matcher', bids: 4, nearPrize: 2 })
    expect(state.history.map((round) => round.prize)).toEqual([3, 12, 1, 11])
    // The forced last card is not a bid with a choice.
    expect(readPlayer(Array<Belief>(13).fill(belief(0.45, 0.15, 0.1, 0.3)), fixedMatch())?.bids).toBe(12)
  })

  it('reads a strict prize-matcher against Sable as one, within a few rounds', { timeout: 60_000 }, () => {
    for (const seed of [42, 21, 5]) {
      const sable = engineForModel(expert)
      const match = play(sable, seed, matchPrize)
      const read = readPlayer(beliefsOf(sable, match), match)!
      expect(read.kind).toBe('matcher')
      expect(read.round).toBeGreaterThanOrEqual(2)
      expect(read.round).toBeLessThanOrEqual(6)
      expect(read.share).toBeGreaterThan(0.99)
      expect(read).toMatchObject({ bids: 12, nearPrize: 12 })
      const text = readabilityText(read, 'Sable')
      expect(text.headline).toBe(`Sable read you as a prize-matcher by round ${read.round}.`)
      expect(text.detail).toContain('all 12 were within one of the prize')
    }
    // The same bids against fixed replies (the e2e match): the read lands in round 4.
    const fixed = fixedMatch()
    const read = readPlayer(beliefsOf(engineForModel(expert), fixed), fixed)!
    expect(read).toMatchObject({ kind: 'matcher', round: 4 })
    expect(readabilityText(read, 'Sable')).toEqual({
      headline: 'Sable read you as a prize-matcher by round 4.',
      detail: 'Sable keeps a running guess at how you bid. After your first 3 bids it was at least 90% sure that your bids follow the prize, and it ended the match over 99% sure. Of your 12 bids with a choice of card, all 12 were within one of the prize. From then on Sable bid against that habit, so some of the better bids the coach names were only there because Sable expected yours.',
    })
  })

  it('reads a random bidder as random, not as a prize-matcher', { timeout: 60_000 }, () => {
    const sable = engineForModel(expert)
    const match = play(sable, 11, anyCard)
    const read = readPlayer(beliefsOf(sable, match), match)!
    expect(read.kind).toBe('random')
    expect(read.nearPrize).toBeLessThan(read.bids / 2)
    expect(readabilityText(read, 'Sable').headline).toBe(`Sable read your bids as random by round ${read.round}.`)
  })

  it('reads the player for Echo too, starting from what it had learned', { timeout: 60_000 }, () => {
    const earlier = [3, 4].map((seed) => {
      const match = play(engineForModel(expert), seed, matchPrize)
      return { seed, bids: match.history.map((round) => [round.humanBid, round.botBid] as const) }
    })
    const lesson = playerBids(earlier)
    const echo = createEngine(expertBuffer(), 'adaptive') as AdaptiveEngine
    echo.learn(lesson)
    const match = play(echo, 21, matchPrize)
    const taught = beliefsOf(echo, match, lesson)!
    expect(taught).toHaveLength(13)
    // Echo starts more sure of a prize-matcher than the Expert's prior, and keeps a share for its learned habits.
    expect(readShares(taught[0]).matcher).toBeGreaterThan(0.6)
    expect(taught[0].habit).toBeGreaterThan(0)
    const read = readPlayer(taught, match)!
    expect(read.kind).toBe('matcher')
    expect(read.round).toBeLessThanOrEqual(4)
    // Replayed without the lesson it is the Expert's view, from the Expert's prior.
    expect(readShares(beliefsOf(echo, match)![0]).matcher).toBeCloseTo(0.6, 9)
  })
})

describe('the words for a read (plan 6.15)', () => {
  const read = (overrides: Partial<PlayerRead>): PlayerRead => ({ kind: 'matcher', round: 4, leaning: 'matcher', share: 0.97, bids: 12, nearPrize: 10, ...overrides })

  it('says what the model held, from when, and one plain count', () => {
    expect(readabilityText(read({}), 'Sable')).toEqual({
      headline: 'Sable read you as a prize-matcher by round 4.',
      detail: 'Sable keeps a running guess at how you bid. After your first 3 bids it was at least 90% sure that your bids follow the prize, and it ended the match 97% sure. Of your 12 bids with a choice of card, 10 were within one of the prize. From then on Sable bid against that habit, so some of the better bids the coach names were only there because Sable expected yours.',
    })
    const random = readabilityText(read({ kind: 'random', leaning: 'random', round: 2, share: 0.999, nearPrize: 1 }), 'Sable')
    expect(random.headline).toBe('Sable read your bids as random by round 2.')
    expect(random.detail).toBe('Sable keeps a running guess at how you bid. After your first bid it was at least 90% sure that your card has no link to the prize, and it ended the match over 99% sure. Of your 12 bids with a choice of card, 1 was within one of the prize. From then on Sable bid as against a card picked without looking at the prize.')
  })

  it('says so when there was nothing to read', () => {
    const balanced = readabilityText(read({ kind: 'balanced', leaning: 'balanced', round: 6, share: 0.93, nearPrize: 0 }), 'Sable')
    expect(balanced.headline).toBe('Sable found no habit to use.')
    expect(balanced.detail).toBe('Sable keeps a running guess at how you bid. After your first 5 bids it was at least 90% sure that you were bidding the balanced mix perfect play uses, and it ended the match 93% sure. Balanced play gives it nothing to aim at. Of your 12 bids with a choice of card, none were within one of the prize.')
    const none = readabilityText(read({ kind: null, round: null, leaning: 'random', share: 0.44, nearPrize: 5 }), 'Sable')
    expect(none.headline).toBe('Sable never settled on a read of you.')
    expect(none.detail).toBe('Sable keeps a running guess at how you bid. It never stayed at least 90% sure of one way of bidding; its best guess at the end, at 44%, was that your card has no link to the prize. Of your 12 bids with a choice of card, 5 were within one of the prize.')
  })

  it('has words for Echo\'s learned habits and for a read held from the first bid', () => {
    const habit = readabilityText(read({ kind: 'habit', leaning: 'habit', round: 1, share: 0.96, bids: 1, nearPrize: 1 }), 'Echo')
    expect(habit.headline).toBe('Echo recognised your bidding from the first bid.')
    expect(habit.detail).toBe('Echo keeps a running guess at how you bid. It came into the match at least 90% sure that you were bidding as in your earlier matches, from the matches it has studied, and it ended the match 96% sure. Of your 1 bid with a choice of card, it was within one of the prize. From then on Echo bid against that habit, so some of the better bids the coach names were only there because Echo expected yours.')
    expect(readabilityText(read({ kind: 'habit', leaning: 'habit', round: 3, bids: 0, nearPrize: 0 }), 'Echo').headline).toBe('Echo recognised your bidding by round 3.')
    expect(readabilityText(read({ bids: 0, nearPrize: 0 }), 'Sable').detail).not.toContain('within one of the prize')
  })
})
