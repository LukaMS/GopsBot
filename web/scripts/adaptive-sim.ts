// The simulation behind bench-adaptive.mjs (plan 6.5): simulated players with fixed habits play a
// run of matches against Sable (the Expert) and against Echo (the adaptive rival) on the same
// deals. Echo learns from the earlier matches of the run, as it does in the app.
import { AdaptiveEngine, engineForModel, type TierEngine } from '../src/bot/engines'
import { parseMlp, type Mlp } from '../src/bot/mlp'
import { sampleStrategy, searchStrategy } from '../src/bot/search'
import { personaDistribution } from '../src/bot/tiers'
import { applyBidPair, startMatch, type MatchState, type Rank } from '../src/game/engine'
import { playerBids, type BidRecord } from '../src/game/habits'
import { encodeBotObservation } from '../src/game/observation'
import { playerPosition } from '../src/game/review'

type Random = () => number
type Style = (state: MatchState, random: Random, match: number, matches: number) => Rank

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

function gaussian(random: Random): number {
  return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())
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
const pot = (state: MatchState) => state.currentPrize! + state.carriedPot

let searchModel: Mlp | null = null
const equilibrium: Style = (state, random) => {
  const { cards, strategy } = searchStrategy(searchModel!, playerPosition(state))
  return sampleStrategy(cards, strategy, random)
}
const hoarder: Style = (state) => (pot(state) >= 9 ? sorted(state).at(-1)! : sorted(state)[0])

export const STYLES: Record<string, Style> = {
  // In the Expert's hypothesis family.
  'noisy-match': (state, random) => nearest(sorted(state), state.currentPrize! + 0.5 * state.carriedPot + 1.5 * gaussian(random)),
  aggressor: (state) => nearest(sorted(state), pot(state) + 2, true),
  // Outside it.
  hoarder,
  sloppy: (state, random) => {
    const cards = sorted(state)
    return sampleStrategy(cards, personaDistribution({ noise: 4, carryWeight: 0.5, waste: 0.5, wasteCards: 3 }, cards, state.currentPrize!, state.carriedPot), random)
  },
  quirky: (state, random) => {
    const cards = sorted(state)
    if (state.currentPrize! >= 12) return cards.at(-1)!
    if (state.currentPrize! <= 3) return cards[0]
    return nearest(cards, state.currentPrize! + 1 + gaussian(random))
  },
  // A strong player, and one who builds a habit and then drops it for strong play.
  equilibrium,
  'hoarder-then-equilibrium': (state, random, match, matches) => (match < matches / 2 ? hoarder(state, random, match, matches) : equilibrium(state, random, match, matches)),
}

export interface MatchResult {
  readonly run: number
  readonly match: number
  readonly bot: 'expert' | 'echo'
  /** The bot's result: 1 win, 0.5 draw, 0 loss. */
  readonly score: number
  readonly margin: number
  readonly learned: number
}

/** Play `runs` runs of `matches` matches of `style` against both bots. */
export function simulate(modelBase64: string, styleName: string, runs: number, matches: number, seed: number): MatchResult[] {
  const bytes = Uint8Array.from(Buffer.from(modelBase64, 'base64'))
  const mlp = parseMlp(bytes.buffer)
  searchModel = mlp
  const style = STYLES[styleName]
  if (!style) throw new Error(`Unknown style ${styleName}; try ${Object.keys(STYLES).join(', ')}.`)
  const results: MatchResult[] = []
  for (const bot of ['expert', 'echo'] as const) {
    for (let run = 0; run < runs; run += 1) {
      const engine: TierEngine = bot === 'echo' ? new AdaptiveEngine(mlp) : engineForModel(mlp)
      const history: BidRecord[] = []
      for (let match = 0; match < matches; match += 1) {
        const dealSeed = (seed * 1_000_003 + run * 7919 + match * 104_729) >>> 0
        // The player and the bot draw from their own streams, the same for both bots.
        const playerRandom = seeded(dealSeed ^ 0x5eed)
        const botRandom = seeded(dealSeed ^ 0xb07)
        let learned = 0
        if (engine instanceof AdaptiveEngine) learned = engine.learn(playerBids(history))?.bids ?? 0
        let state = startMatch(dealSeed)
        while (state.phase !== 'complete') {
          const human = style(state, playerRandom, match, matches)
          const answer = engine.choose(encodeBotObservation(state, 2), state.remainingBotBids, botRandom)
          state = applyBidPair(state, human, answer)
        }
        history.unshift({ seed: state.seed, bids: state.history.map((round) => [round.humanBid, round.botBid] as const) })
        const score = state.winner === 'bot' ? 1 : state.winner === 'draw' ? 0.5 : 0
        results.push({ run, match, bot, score, margin: state.botScore - state.humanScore, learned })
      }
    }
  }
  return results
}
