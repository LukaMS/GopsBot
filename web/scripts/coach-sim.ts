// The simulation behind bench-coach.mjs (plan 6.14): simulated players with fixed bidding styles
// play seeded matches against the shipped rivals, and every match is reviewed the way the app does
// it: the rival's rounds are replayed through a fresh engine for its mix, the Expert's search values
// each bid against that mix and against perfect play, and `reviewRound` grades it.
import { analyzePosition, type PositionAnalysis } from '../src/bot/analysis'
import { AdaptiveEngine, createEngine, replayMixes, type BidMix, type TierEngine } from '../src/bot/engines'
import { parseMlp, type Mlp } from '../src/bot/mlp'
import { sampleStrategy, searchStrategy } from '../src/bot/search'
import { applyBidPair, startMatch, type MatchState, type Rank } from '../src/game/engine'
import { playerBids, type BidRecord } from '../src/game/habits'
import { encodeBotObservation } from '../src/game/observation'
import { readPlayer, type PlayerRead } from '../src/game/readability'
import { needsAnalysis, playerPosition, reviewPositions, reviewRound, rivalRounds, type Grade } from '../src/game/review'

type Random = () => number

/** What a style may look at: the table, its own random stream, and the coach's view of the round (with the rival's mix). */
interface Turn {
  readonly state: MatchState
  readonly random: Random
  readonly analysis: () => PositionAnalysis
}
type Style = (turn: Turn) => Rank

function seeded(seed: number): Random {
  let value = seed >>> 0
  return () => {
    value = (value + 0x6d2b79f5) >>> 0
    let next = value
    next = Math.imul(next ^ (next >>> 15), next | 1)
    next ^= next + Math.imul(next ^ (next >>> 7), next | 61)
    return ((next ^ (next >>> 14)) >>> 0) / 4294967296
  }
}

/** The legal card nearest `target`; exact ties go low, or high with `high`. */
function nearest(hand: readonly Rank[], target: number, high = false): Rank {
  let best = hand[0]
  for (const card of hand) {
    const better = Math.abs(card - target) < Math.abs(best - target) || (Math.abs(card - target) === Math.abs(best - target) && (high ? card > best : card < best))
    if (better) best = card
  }
  return best
}

const sorted = (state: MatchState) => [...state.remainingHumanBids].sort((a, b) => a - b)

let coach: Mlp | null = null

export const STYLES: Record<string, Style> = {
  /** Any card, equally likely. */
  random: ({ state, random }) => sorted(state)[Math.floor(random() * state.remainingHumanBids.length)],
  /** The card nearest the prize, every time. */
  'match-prize': ({ state }) => nearest(sorted(state), state.currentPrize!),
  /** One over the prize. */
  'match-prize+1': ({ state }) => nearest(sorted(state), state.currentPrize! + 1, true),
  /** The search bot's equilibrium mix: sound play that takes no notice of the rival. */
  equilibrium: ({ state, random }) => {
    const { cards, strategy } = searchStrategy(coach!, playerPosition(state))
    return sampleStrategy(cards, strategy, random)
  },
  /** The best reply to the mix the rival is about to play, as the coach values it. */
  'best-reply': ({ analysis }) => {
    const { cards, rival } = analysis()
    let best = 0
    rival!.bidValues.forEach((value, index) => { if (value > rival!.bidValues[best]) best = index })
    return cards[best]
  },
}

export const RIVALS = ['beginner', 'casual', 'skilled', 'expert', 'echo'] as const
export type Rival = (typeof RIVALS)[number]

export interface BidSample {
  readonly round: number
  /** Win chance given away against the rival's mix, and against perfect play. */
  readonly loss: number
  readonly perfectLoss: number
  readonly grade: Grade
  readonly perfectGrade: Grade
  /** Cards in the hand, how many were within the Best limit of the best one, and whether that made the round flat (plan 6.15). */
  readonly options: number
  readonly fine: number
  readonly flat: boolean
}

export interface GameSample {
  readonly game: number
  /** The player's result: 1 win, 0.5 draw, 0 loss. */
  readonly score: number
  readonly margin: number
  /** The graded bids. */
  readonly bids: readonly BidSample[]
  /** Largest difference between a mix the rival played and the same round's mix in the review's replay. */
  readonly replayDrift: number
  /** What the rival's model made of the player (plan 6.15): the Expert and Echo; null for the other rivals. */
  readonly read: PlayerRead | null
}

/** The shipped 13-card files: the Beginner's persona JSON as text, the networks as base64. */
export interface Models {
  readonly beginner: string
  readonly casual: string
  readonly skilled: string
  readonly expert: string
}

function buffer(base64: string): ArrayBuffer {
  const bytes = Uint8Array.from(Buffer.from(base64, 'base64'))
  return bytes.buffer
}

function rivalEngine(models: Models, rival: Rival): TierEngine {
  if (rival === 'beginner') return createEngine(new TextEncoder().encode(models.beginner).buffer as ArrayBuffer)
  if (rival === 'echo') return createEngine(buffer(models.expert), 'adaptive')
  return createEngine(buffer(models[rival]))
}

/** Play `games` seeded matches of `styleName` against `rival` and review each. */
export function simulate(models: Models, rival: Rival, styleName: string, games: number, seed: number): GameSample[] {
  const style = STYLES[styleName]
  if (!style) throw new Error(`Unknown style ${styleName}; try ${Object.keys(STYLES).join(', ')}.`)
  if (!RIVALS.includes(rival)) throw new Error(`Unknown rival ${rival}; try ${RIVALS.join(', ')}.`)
  coach = parseMlp(buffer(models.expert))
  const engine = rivalEngine(models, rival)
  const history: BidRecord[] = []
  const samples: GameSample[] = []
  for (let game = 0; game < games; game += 1) {
    const dealSeed = (seed * 1_000_003 + game * 104_729) >>> 0
    const playerRandom = seeded(dealSeed ^ 0x5eed)
    const botRandom = seeded(dealSeed ^ 0xb07)
    // Echo starts each match from the earlier matches of the run, as it does in the app.
    const lesson = engine instanceof AdaptiveEngine ? playerBids(history) : []
    if (engine instanceof AdaptiveEngine) engine.learn(lesson)
    let state = startMatch(dealSeed)
    const played: BidMix[] = []
    while (state.phase !== 'complete') {
      const now = state
      const mix = engine.distribution(encodeBotObservation(now, 2), now.remainingBotBids)
      played.push(mix)
      const answer = sampleStrategy(mix.cards, mix.strategy, botRandom)
      const human = style({ state: now, random: playerRandom, analysis: () => analyzePosition(coach!, playerPosition(now), mix.strategy) })
      state = applyBidPair(now, human, answer)
    }
    history.unshift({ seed: state.seed, bids: state.history.map((round) => [round.humanBid, round.botBid] as const) })

    // The review, as the worker and `useMatchReview` run it.
    const mixes = replayMixes(engine, rivalRounds(state, 2), lesson)
    let replayDrift = 0
    mixes.forEach((mix, index) => mix.strategy.forEach((weight, card) => { replayDrift = Math.max(replayDrift, Math.abs(weight - played[index].strategy[card])) }))
    const bids: BidSample[] = []
    reviewPositions(state).forEach((entry, index) => {
      if (!needsAnalysis(entry)) return
      const review = reviewRound(state.history[index], entry, analyzePosition(coach!, entry.position, mixes[index].strategy))
      bids.push({ round: review.round, loss: review.loss, perfectLoss: review.perfectLoss, grade: review.grade, perfectGrade: review.perfectGrade, options: review.options, fine: review.fine, flat: review.flat })
    })
    const read = readPlayer(mixes.every((mix) => mix.belief) ? mixes.map((mix) => mix.belief!) : null, state)
    samples.push({ game, score: state.winner === 'human' ? 1 : state.winner === 'draw' ? 0.5 : 0, margin: state.humanScore - state.botScore, bids, replayDrift, read })
  }
  return samples
}
