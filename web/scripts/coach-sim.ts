// The simulation behind bench-coach.mjs (plan P8.3): players with known ways of bidding play seeded
// matches against the shipped rivals, and every match is reviewed the way the app does it. `check`
// compares the coach's network rounds with the exact solver.
import { analyzeBid, coachPayoff, judgeBid, type Evidence } from '../src/bot/analysis'
import { AdaptiveEngine, createEngine, type BidMix, type TierEngine } from '../src/bot/engines'
import { solveMatrixGame } from '../src/bot/matrixGame'
import { parseMlp, type Mlp } from '../src/bot/mlp'
import { sampleStrategy, searchStrategy } from '../src/bot/search'
import { applyBidPair, startMatch, type MatchState, type Rank } from '../src/game/engine'
import { playerBids, type BidRecord } from '../src/game/habits'
import { encodeBotObservation } from '../src/game/observation'
import { gradeFor, needsAnalysis, playerPosition, readPattern, reviewPositions, reviewRound, type Grade, type Pattern, type RoundReview } from '../src/game/review'

type Random = () => number

/** What a way of bidding may look at: the table, its own random stream and the shipped tiers. */
interface Turn {
  readonly state: MatchState
  readonly random: Random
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

/** The match from the other seat, for a player who bids with a rival's engine. */
function mirrored(state: MatchState): MatchState {
  return { ...state, humanScore: state.botScore, botScore: state.humanScore, remainingHumanBids: state.remainingBotBids, remainingBotBids: state.remainingHumanBids }
}

let coach: Mlp | null = null
let mara: TierEngine | null = null

export const STYLES: Record<string, Style> = {
  /** Best play, as the search bot sees it: its network from one seat, and its own endgame solver. */
  'best play': ({ state, random }) => {
    const { cards, strategy } = searchStrategy(coach!, playerPosition(state))
    return sampleStrategy(cards, strategy, random)
  },
  /** Mara's policy network: a strong player who doesn't search. */
  strong: ({ state, random }) => {
    const mix = mara!.distribution(encodeBotObservation(mirrored(state), 2), state.remainingHumanBids)
    return sampleStrategy(mix.cards, mix.strategy, random)
  },
  /** One of the three cards nearest the prize, the nearest most often: how many people play. */
  loose: ({ state, random }) => {
    const order = [...state.remainingHumanBids].sort((a, b) => Math.abs(a - state.currentPrize!) - Math.abs(b - state.currentPrize!) || a - b)
    return order[Math.floor(random() * random() * Math.min(3, order.length))]
  },
  /** The card nearest the prize, every time. */
  'match the prize': ({ state }) => nearest(sorted(state), state.currentPrize!),
  /** Any card, equally likely. */
  random: ({ state, random }) => sorted(state)[Math.floor(random() * state.remainingHumanBids.length)],
}

export const RIVALS = ['beginner', 'casual', 'skilled', 'expert', 'echo'] as const
export type Rival = (typeof RIVALS)[number]

export interface GameSample {
  readonly game: number
  /** The player's result: 1 win, 0.5 draw, 0 loss. */
  readonly score: number
  /** The graded bids. */
  readonly bids: readonly { readonly round: number; readonly loss: number; readonly grade: Grade }[]
  readonly pattern: Pattern | null
  /**
   * The missed reads: what each would have gained by the coach's numbers, and what it would really
   * have gained against the mix the rival was playing in that round.
   */
  readonly reads: readonly { readonly told: number; readonly real: number }[]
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

function load(models: Models): Mlp {
  coach = parseMlp(buffer(models.expert))
  mara = createEngine(buffer(models.skilled))
  return coach
}

/** Play `games` seeded matches of `styleName` against `rival` and review each. */
export function simulate(models: Models, rival: Rival, styleName: string, games: number, seed: number): GameSample[] {
  const style = STYLES[styleName]
  if (!style) throw new Error(`Unknown style ${styleName}; try ${Object.keys(STYLES).join(', ')}.`)
  if (!RIVALS.includes(rival)) throw new Error(`Unknown rival ${rival}; try ${RIVALS.join(', ')}.`)
  const model = load(models)
  const engine = rivalEngine(models, rival)
  const history: BidRecord[] = []
  return Array.from({ length: games }, (_, game) => {
    const dealSeed = (seed * 1_000_003 + game * 104_729) >>> 0
    const playerRandom = seeded(dealSeed ^ 0x5eed)
    const botRandom = seeded(dealSeed ^ 0xb07)
    // Echo starts each match from the earlier matches of the run, as it does in the app.
    if (engine instanceof AdaptiveEngine) engine.learn(playerBids(history))
    let state = startMatch(dealSeed)
    const played: BidMix[] = []
    while (state.phase !== 'complete') {
      const mix = engine.distribution(encodeBotObservation(state, 2), state.remainingBotBids)
      played.push(mix)
      state = applyBidPair(state, style({ state, random: playerRandom }), sampleStrategy(mix.cards, mix.strategy, botRandom))
    }
    history.unshift({ seed: state.seed, bids: state.history.map((round) => [round.humanBid, round.botBid] as const) })
    const reviews: RoundReview[] = []
    const reads: GameSample['reads'][number][] = []
    let evidence: Evidence | undefined
    reviewPositions(state).forEach((entry, index) => {
      if (!needsAnalysis(entry)) return
      const result = state.history[index]
      const analysis = analyzeBid(model, entry.position, result.humanBid, result.botBid, evidence)
      evidence = analysis.evidence
      const review = reviewRound(result, entry, analysis)
      reviews.push(review)
      if (!review.missed) return
      const hand = [...entry.position.own].sort((a, b) => a - b)
      const { matrix } = coachPayoff(model, entry.position)
      const worth = (card: Rank) => matrix[hand.indexOf(card)].reduce((sum, value, j) => sum + value * played[index].strategy[j], 0) / 2
      reads.push({ told: review.missed.to - review.missed.from, real: worth(review.missed.card) - worth(result.humanBid) })
    })
    return { game, score: state.winner === 'human' ? 1 : state.winner === 'draw' ? 0.5 : 0, bids: reviews.map(({ round, loss, grade }) => ({ round, loss, grade })), pattern: readPattern(reviews), reads }
  })
}

export interface CheckedBid {
  /** What the bid gave away by the network's numbers, and by the exact ones. */
  readonly network: number
  readonly exact: number
  /** How often best play, solved exactly, makes this bid. */
  readonly best: number
}

/**
 * Every card of the hand in positions with `cards` cards each, judged once with the network's
 * numbers and once with the exact ones. The positions come from loose, strong and random play.
 */
export function check(models: Models, cards: number, seconds: number, seed: number): CheckedBid[][] {
  const model = load(models)
  const engine = rivalEngine(models, 'skilled')
  const styles = [STYLES.loose, STYLES.strong, STYLES.loose, STYLES.random]
  const positions: CheckedBid[][] = []
  const started = performance.now()
  for (let game = 0; performance.now() - started < seconds * 1000; game += 1) {
    const dealSeed = (seed * 1_000_003 + game * 104_729) >>> 0
    const random = seeded(dealSeed ^ 0xc4ec)
    let state = startMatch(dealSeed)
    let evidence: Evidence | undefined
    while (state.remainingHumanBids.length > cards) {
      const mix = engine.distribution(encodeBotObservation(state, 2), state.remainingBotBids)
      const answer = sampleStrategy(mix.cards, mix.strategy, random)
      const bid = styles[game % styles.length]({ state, random })
      evidence = judgeBid(model, playerPosition(state), bid, answer, evidence, 0).evidence
      state = applyBidPair(state, bid, answer)
    }
    const position = playerPosition(state)
    const left = position.prize + position.carried + position.unrevealed.reduce((sum, prize) => sum + prize, 0)
    if (Math.abs(position.ownScore - position.rivalScore) > left) continue
    const result = { ...startMatch(1).history[0], round: state.round, prize: state.currentPrize!, potValue: 0 }
    const loss = (bid: Rank, exactCards: number) => reviewRound({ ...result, humanBid: bid }, { round: state.round, position, decided: false }, judgeBid(model, position, bid, position.rival[0], evidence, exactCards)).loss
    const best = solveMatrixGame(coachPayoff(model, position, cards).matrix).row
    positions.push([...position.own].sort((a, b) => a - b).map((bid, index) => ({ network: loss(bid, 0), exact: loss(bid, cards), best: Math.max(0, best[index]) })))
  }
  return positions
}

export { gradeFor }
