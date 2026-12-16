/**
 * Echo, the adaptive rival (plan 6.5): the Expert's engine (`exploit.ts`) starting each match from
 * what it has learned about the player in earlier matches, instead of the same prior every time.
 *
 * Two things carry over from match to match, both learned from the player's own bids
 * (`game/habits.ts`, the latest 50 matches, older ones counting less):
 *
 * 1. **Which of the Expert's hypotheses fit the player.** The face-value matchers, rank matchers
 *    and the uniform bidder in the model file are scored on every past bid. Their weighted
 *    log-likelihoods turn the file's prior into a posterior, which becomes this match's prior.
 *    The equilibrium hypothesis can't be scored this way (it needs the search's matrix for every
 *    past round), so it keeps its share of the prior, and the match's own bids decide it as before.
 * 2. **Habits outside those hypotheses.** Four kernel estimates of "what this player bids in
 *    positions like this one", two in face values (bid minus prize, by prize) and two in ranks
 *    (where the bid sits in the hand, by where the prize sits among the prizes left), one sharp
 *    and one broad of each, all also by the carried pot. They catch habits like "dump the lowest
 *    card on small prizes and the King on the biggest", which no single hypothesis in the file
 *    describes. Each is scored prequentially (every bid by the estimate built from the bids
 *    before it), so a habit only gains weight for predicting bids it hadn't seen. They also learn
 *    from the bids of the match in progress.
 *
 * The prior keeps `FLOOR` of the file's own prior, so a player who changes style is followed
 * within a match. The risk budget is unchanged: each match starts with the file's `safety`, so
 * a player who builds a habit and then punishes it can take about as much as from the Expert
 * (measured in plan 6.11 with the Python twin, `training/gops_rl/adaptive.py`: within 0.014; see
 * `training/reports/echo-probe/`).
 */
import type { PlayerBid } from '../game/habits'
import { OpponentModel, type Adaptation, type BidContext, type ExtraHypothesis } from './exploit'
import type { ExploitHeader } from './mlp'

interface HabitShape {
  readonly name: string
  readonly kind: 'face' | 'rank'
  /** Kernel width over the position: the prize (face) or its place among the prizes left, 0-1 (rank). */
  readonly context: number
  /** Kernel width over the bid: bid minus prize (face) or its place in the hand, 0-1 (rank). */
  readonly target: number
}

export const HABITS: readonly HabitShape[] = [
  { name: 'face-sharp', kind: 'face', context: 0.5, target: 0.5 },
  { name: 'face-broad', kind: 'face', context: 1.5, target: 1 },
  { name: 'rank-sharp', kind: 'rank', context: 0.04, target: 0.04 },
  { name: 'rank-broad', kind: 'rank', context: 0.12, target: 0.1 },
]

/** Kernel width over the carried pot, in points. */
const CARRY_WIDTH = 3
/** Pseudo-count of a uniform guess in every habit estimate. */
const SMOOTHING = 1
/** Skip earlier bids whose position is this unlike the current one. */
const NEGLIGIBLE = 1e-4
/** Prior weight of each habit, against the file's hypotheses (which sum to 1). */
const HABIT_PRIOR = 0.05
/** Share of the file's prior kept under the learned one. */
export const FLOOR = 0.1

/** Where a bid sits: its context coordinate and, for each card in hand, its target coordinate. */
function coordinates(kind: HabitShape['kind'], context: BidContext): { x: number; targets: Float64Array } {
  const cards = context.rivalCards
  if (kind === 'face') return { x: context.prize, targets: Float64Array.from(cards, (card) => card - context.prize) }
  const span = Math.max(cards.length - 1, 1)
  const below = context.unrevealed.filter((prize) => prize < context.prize).length
  return { x: below / span, targets: Float64Array.from(cards, (_, index) => index / span) }
}

/** One habit estimate: earlier bids as points, kept as (context, carried, bid target, weight). */
export class HabitHypothesis implements ExtraHypothesis {
  private x: number[] = []
  private carried: number[] = []
  private target: number[] = []
  private weight: number[] = []
  private learned = 0

  constructor(readonly shape: HabitShape) {}

  get size(): number {
    return this.x.length
  }

  predict(context: BidContext): Float64Array {
    const count = context.rivalCards.length
    const { x, targets } = coordinates(this.shape.kind, context)
    const result = new Float64Array(count)
    const share = new Float64Array(count)
    const contextScale = -0.5 / (this.shape.context * this.shape.context)
    const targetScale = -0.5 / (this.shape.target * this.shape.target)
    const carryScale = -0.5 / (CARRY_WIDTH * CARRY_WIDTH)
    let mass = 0
    for (let i = 0; i < this.x.length; i += 1) {
      const dx = this.x[i] - x
      const dc = this.carried[i] - context.carried
      const strength = this.weight[i] * Math.exp(contextScale * dx * dx + carryScale * dc * dc)
      if (strength < NEGLIGIBLE) continue
      let total = 0
      for (let card = 0; card < count; card += 1) {
        const dt = targets[card] - this.target[i]
        share[card] = Math.exp(targetScale * dt * dt)
        total += share[card]
      }
      if (!(total > 0)) continue
      for (let card = 0; card < count; card += 1) result[card] += (strength * share[card]) / total
      mass += strength
    }
    const denominator = mass + SMOOTHING
    for (let card = 0; card < count; card += 1) result[card] = (result[card] + SMOOTHING / count) / denominator
    return result
  }

  /** Add a bid. Bids added after `settle` are this match's, and `reset` drops them. */
  add(context: BidContext, card: number, weight: number): void {
    const index = context.rivalCards.indexOf(card)
    if (index < 0) throw new Error('The bid is not in the hand.')
    const { x, targets } = coordinates(this.shape.kind, context)
    this.x.push(x)
    this.carried.push(context.carried)
    this.target.push(targets[index])
    this.weight.push(weight)
  }

  /** Everything added so far is history; later bids belong to the match in progress. */
  settle(): void {
    this.learned = this.x.length
  }

  reset(): void {
    for (const list of [this.x, this.carried, this.target, this.weight]) list.length = this.learned
  }
}

function contextOf(bid: PlayerBid): BidContext {
  return { rivalCards: bid.hand, prize: bid.prize, carried: bid.carried, unrevealed: bid.unrevealed }
}

/** What Echo knows about the player: priors for the next match, and the habits that keep learning during it. */
export class PlayerProfile implements Adaptation {
  readonly extras: readonly HabitHypothesis[]
  readonly priors: readonly number[]
  /** Each hypothesis's weighted log-likelihood over the history (the file's, then the habits'; NaN for equilibrium). */
  readonly evidence: Float64Array
  readonly bids: number

  constructor(exploit: ExploitHeader, history: readonly PlayerBid[]) {
    const { hypotheses, lapse } = exploit
    const habits = HABITS.map((shape) => new HabitHypothesis(shape))
    const file = new OpponentModel(hypotheses, lapse)
    const evidence = new Float64Array(hypotheses.length + habits.length)
    for (const bid of history) {
      const context = contextOf(bid)
      const cards = context.rivalCards.length
      const index = context.rivalCards.indexOf(bid.bid)
      if (index < 0 || cards < 2) continue
      const prizeRank = 1 + context.unrevealed.filter((prize) => prize < bid.prize).length
      const uniform = new Float64Array(cards).fill(1 / cards)
      const predictions = file.predict(context.rivalCards, bid.prize, bid.carried, prizeRank, uniform)
      for (let h = 0; h < hypotheses.length; h += 1) evidence[h] += bid.weight * Math.log(predictions[h][index])
      habits.forEach((habit, offset) => {
        // Scored before it learns this bid, with the same lapse the match model will add.
        const chance = (1 - lapse) * habit.predict(context)[index] + lapse / cards
        evidence[hypotheses.length + offset] += bid.weight * Math.log(chance)
        habit.add(context, bid.bid, bid.weight)
      })
    }
    for (const habit of habits) habit.settle()

    // The posterior over everything but the equilibrium hypothesis, which keeps the file's share.
    const filePriors = hypotheses.map((hypothesis) => hypothesis.prior)
    const fileTotal = filePriors.reduce((sum, prior) => sum + prior, 0)
    const learnable = [...hypotheses.map((hypothesis) => hypothesis.kind !== 'equilibrium'), ...habits.map(() => true)]
    const base = [...filePriors.map((prior) => prior / fileTotal), ...habits.map(() => HABIT_PRIOR)]
    const logits = base.map((prior, h) => (learnable[h] ? Math.log(prior) + evidence[h] : -Infinity))
    const maximum = Math.max(...logits)
    const posterior = logits.map((logit) => (Number.isFinite(logit) ? Math.exp(logit - maximum) : 0))
    const posteriorTotal = posterior.reduce((sum, value) => sum + value, 0)
    const baseTotal = base.reduce((sum, value, h) => sum + (learnable[h] ? value : 0), 0)
    // The equilibrium hypothesis keeps exactly its share of the file's prior; the rest is learned.
    const free = 1 - base.reduce((sum, value, h) => sum + (learnable[h] ? 0 : value), 0)
    this.priors = base.map((prior, h) => {
      if (!learnable[h]) return prior
      const mixed = (1 - FLOOR) * (posterior[h] / posteriorTotal) + FLOOR * (prior / baseTotal)
      // A floor keeps every prior positive even where the history rules a hypothesis out.
      return Math.max(free * mixed, 1e-12)
    })
    for (let h = 0; h < hypotheses.length; h += 1) if (!learnable[h]) evidence[h] = Number.NaN
    this.extras = habits
    this.evidence = evidence
    this.bids = history.length
  }

  reset(): void {
    for (const habit of this.extras) habit.reset()
  }

  observe(context: BidContext, card: number): void {
    if (context.rivalCards.length < 2) return
    for (const habit of this.extras) habit.add(context, card, 1)
  }
}
