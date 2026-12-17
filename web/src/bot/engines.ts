/**
 * One engine per tier file (plan 2.3). The worker loads a file, and the file says how to play:
 *
 * - a persona JSON file (`gops-persona`): Beginner;
 * - a `.gmlp` policy network, optionally with a `play` header (temperature and persona mix): Casual
 *   and Skilled;
 * - a `.gmlp` value network with a `search` header: depth-1 search, and with `search.exploit` the
 *   Expert, which exploits the rival on top of the search.
 *
 * Echo (plan 6.5) is the Expert's file played by `AdaptiveEngine`, which also learns from the
 * player's earlier matches (`adaptive.ts`).
 *
 * Every engine plays one deal length, given when it is built: the manifest's `deckSize` (13, or a
 * quick game's 9 or 7, plan 6.7). A search file must have been trained for that length; policy
 * networks exist only for 13 cards. A search file also plays one tie rule (the "ties discard"
 * variant, plan 6.7, has value networks of its own); personas and policies play either rule. Open-hand
 * games (plan 6.7) have their own search files too, which read the prize order (observation v3);
 * personas and policies don't read it, so they play either way.
 */
import { STANDARD_ORDER, STANDARD_TIES, type PrizeOrder, type Rank, type TieRule } from '../game/engine'
import type { PlayerBid } from '../game/habits'
import { PlayerProfile } from './adaptive'
import { ExpertEngine, type Belief } from './exploit'
import { Mlp, parseMlp } from './mlp'
import { modelDeckSize, modelPrizeOrder, modelTies, positionFromObservation, sampleStrategy, searchStrategy } from './search'
import { parsePersonaFile, personaDistribution, playDistribution, type Persona } from './tiers'
import type { BotEngine, EngineVariant } from './types'

/** A bot's mix in one position: its cards, ascending, and how often it bids each. */
export interface BidMix {
  readonly cards: readonly Rank[]
  readonly strategy: Float64Array
  /** From the Expert and Echo: what their model of the rival held when they chose this mix (plan 6.15). */
  readonly belief?: Belief
}

export interface TierEngine {
  readonly kind: BotEngine
  /** Whether the engine follows a match from round to round (the Expert and Echo read the rival as it goes). */
  readonly stateful: boolean
  /** Cards in the deals this engine plays. */
  readonly deckSize: number
  /** The tie rule a search engine was trained for; absent for engines that play either rule. */
  readonly ties?: TieRule
  /** Whether a search engine plays open-hand games; absent for engines that play either way. */
  readonly prizeOrder?: PrizeOrder
  /** The value network of a search engine, which the coach (`analysis.ts`) reads too. */
  readonly searchModel?: Mlp
  /**
   * The mix the engine plays in a position; `choose` samples from it. `legalRanks` must be the bot's
   * hand. A stateful engine moves on a round with every call, so it expects each round of a match
   * once, in order.
   */
  distribution(observation: ArrayLike<number>, legalRanks: readonly Rank[]): BidMix
  /** Pick a bid: one draw from `distribution`, with the same rules about calls. */
  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random?: () => number): Rank
  /** An engine for the same file that has seen no match yet (itself, when it keeps no match state). */
  fresh(): TierEngine
}

/** The shared `choose`: one draw from the engine's mix. */
function draw(engine: TierEngine, observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number): Rank {
  const { cards, strategy } = engine.distribution(observation, legalRanks)
  return sampleStrategy(cards, strategy, random)
}

const GMLP_MAGIC = [0x47, 0x4d, 0x4c, 0x50]

function checkSize(mlp: Mlp, observation: ArrayLike<number>): void {
  if (observation.length !== mlp.observationSize) throw new Error(`The model expects ${mlp.observationSize} inputs but got ${observation.length}.`)
}

function checkHand(observation: ArrayLike<number>, legalRanks: readonly Rank[], deckSize: number) {
  const position = positionFromObservation(observation, deckSize)
  const legal = new Set(legalRanks)
  if (legal.size !== position.own.length || position.own.some((card) => !legal.has(card))) {
    throw new Error('The legal bids do not match the bot hand in the observation.')
  }
  return position
}

class PersonaEngine implements TierEngine {
  readonly kind = 'persona'
  readonly stateful = false
  constructor(private readonly persona: Persona, readonly deckSize: number) {}

  distribution(observation: ArrayLike<number>, legalRanks: readonly Rank[]): BidMix {
    const position = checkHand(observation, legalRanks, this.deckSize)
    const cards = [...position.own].sort((a, b) => a - b)
    return { cards, strategy: personaDistribution(this.persona, cards, position.prize, position.carried) }
  }

  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number = Math.random): Rank {
    return draw(this, observation, legalRanks, random)
  }

  fresh(): TierEngine {
    return this
  }
}

class PolicyEngine implements TierEngine {
  readonly kind = 'policy'
  readonly stateful = false
  readonly deckSize = 13
  constructor(private readonly mlp: Mlp) {}

  distribution(observation: ArrayLike<number>, legalRanks: readonly Rank[]): BidMix {
    checkSize(this.mlp, observation)
    const position = checkHand(observation, legalRanks, this.deckSize)
    const cards = [...position.own].sort((a, b) => a - b)
    const { logits } = this.mlp.forward(observation)
    if (logits.length !== 13) throw new Error('The model returned an invalid action vector.')
    return { cards, strategy: playDistribution(this.mlp.header.play, logits, cards, position.prize, position.carried) }
  }

  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number = Math.random): Rank {
    return draw(this, observation, legalRanks, random)
  }

  fresh(): TierEngine {
    return this
  }
}

class SearchEngine implements TierEngine {
  readonly kind = 'search'
  readonly stateful = false
  readonly deckSize: number
  readonly ties: TieRule
  readonly prizeOrder: PrizeOrder
  constructor(private readonly mlp: Mlp) {
    this.deckSize = modelDeckSize(mlp)
    this.ties = modelTies(mlp)
    this.prizeOrder = modelPrizeOrder(mlp)
  }

  get searchModel(): Mlp {
    return this.mlp
  }

  distribution(observation: ArrayLike<number>, legalRanks: readonly Rank[]): BidMix {
    checkSize(this.mlp, observation)
    const { cards, strategy } = searchStrategy(this.mlp, checkHand(observation, legalRanks, this.deckSize))
    return { cards, strategy }
  }

  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number = Math.random): Rank {
    return draw(this, observation, legalRanks, random)
  }

  fresh(): TierEngine {
    return this
  }
}

class ExploitEngine implements TierEngine {
  readonly kind = 'exploit'
  readonly stateful = true
  readonly deckSize: number
  readonly ties: TieRule
  readonly prizeOrder: PrizeOrder
  private readonly expert: ExpertEngine
  constructor(private readonly mlp: Mlp) {
    this.expert = new ExpertEngine(mlp)
    this.deckSize = modelDeckSize(mlp)
    this.ties = modelTies(mlp)
    this.prizeOrder = modelPrizeOrder(mlp)
  }

  get searchModel(): Mlp {
    return this.mlp
  }

  distribution(observation: ArrayLike<number>, legalRanks: readonly Rank[]): BidMix {
    checkSize(this.mlp, observation)
    const { cards, strategy, belief } = this.expert.decide(checkHand(observation, legalRanks, this.deckSize))
    return { cards, strategy, belief }
  }

  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number = Math.random): Rank {
    return draw(this, observation, legalRanks, random)
  }

  fresh(): TierEngine {
    return new ExploitEngine(this.mlp)
  }
}

/** Echo: the Expert's engine, starting each match from what the player's history says about them. */
export class AdaptiveEngine implements TierEngine {
  readonly kind = 'adaptive'
  readonly stateful = true
  /** Echo learns from full games under the standard rule and plays only those. */
  readonly deckSize = 13
  readonly ties: TieRule = STANDARD_TIES
  readonly prizeOrder: PrizeOrder = STANDARD_ORDER
  private readonly expert: ExpertEngine
  private profile: PlayerProfile | null = null

  constructor(private readonly mlp: Mlp) {
    this.expert = new ExpertEngine(mlp)
  }

  get searchModel(): Mlp {
    return this.mlp
  }

  /** Learn from the player's bids (oldest first). The next match starts from what was learned. */
  learn(history: readonly PlayerBid[]): PlayerProfile | null {
    this.profile = history.length > 0 ? new PlayerProfile(this.mlp.header.search!.exploit!, history) : null
    this.expert.adapt(this.profile)
    return this.profile
  }

  distribution(observation: ArrayLike<number>, legalRanks: readonly Rank[]): BidMix {
    checkSize(this.mlp, observation)
    const { cards, strategy, belief } = this.expert.decide(checkHand(observation, legalRanks, this.deckSize))
    return { cards, strategy, belief }
  }

  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number = Math.random): Rank {
    return draw(this, observation, legalRanks, random)
  }

  /** A fresh Echo has learned nothing: teach it again with `learn`. */
  fresh(): AdaptiveEngine {
    return new AdaptiveEngine(this.mlp)
  }
}

/** One round of a match as the bot saw it: its observation and its hand. */
export interface BotRound {
  readonly observation: ArrayLike<number>
  readonly legalRanks: readonly Rank[]
}

/**
 * The mix the bot played in every round of a match (the coach, plan 6.14). The Expert and Echo read
 * the rival as a match goes, so the rounds are replayed in order, from round 1, through an engine
 * that has seen no match; `lesson` is what Echo had learned when the match began. The engine that
 * played is left as it is, so it can be in the middle of another match.
 */
export function replayMixes(engine: TierEngine, rounds: readonly BotRound[], lesson: readonly PlayerBid[] = []): BidMix[] {
  const replay = engine.fresh()
  if (replay instanceof AdaptiveEngine) replay.learn(lesson)
  return rounds.map((round) => replay.distribution(round.observation, round.legalRanks))
}

/**
 * Bring an engine that follows a match up to date with the rounds already played, so a resumed
 * match goes on from what the bot had read of the rival instead of starting over. Teach Echo first.
 */
export function followRounds(engine: TierEngine, rounds: readonly BotRound[]): void {
  if (!engine.stateful) return
  for (const round of rounds) engine.distribution(round.observation, round.legalRanks)
}

/** The engine for a network that's already parsed. */
export function engineForModel(mlp: Mlp): TierEngine {
  const search = mlp.header.search
  if (search?.exploit) return new ExploitEngine(mlp)
  if (search) return new SearchEngine(mlp)
  return new PolicyEngine(mlp)
}

/**
 * Build the engine a downloaded tier file describes, for deals of `deckSize` cards under the `ties`
 * rule with the prize order `prizeOrder` (all the manifest's). With `variant` 'adaptive' the file must
 * be a 13-card standard Expert's.
 */
export function createEngine(data: ArrayBuffer, variant?: EngineVariant, deckSize = 13, ties: TieRule = STANDARD_TIES, prizeOrder: PrizeOrder = STANDARD_ORDER): TierEngine {
  const bytes = new Uint8Array(data)
  const isMlp = bytes.length >= 4 && GMLP_MAGIC.every((value, index) => bytes[index] === value)
  let engine: TierEngine
  if (variant === 'adaptive') {
    const mlp = isMlp ? parseMlp(data) : null
    if (!mlp?.header.search?.exploit) throw new Error('The adaptive rival needs an Expert model.')
    if (modelDeckSize(mlp) !== 13 || modelTies(mlp) !== STANDARD_TIES || modelPrizeOrder(mlp) !== STANDARD_ORDER) throw new Error('The adaptive rival plays full standard games only.')
    engine = new AdaptiveEngine(mlp)
  } else if (isMlp) {
    engine = engineForModel(parseMlp(data))
  } else {
    engine = new PersonaEngine(parsePersonaFile(new TextDecoder().decode(bytes)), deckSize)
  }
  if (engine.deckSize !== deckSize) throw new Error(`This model plays ${engine.deckSize}-card games, not ${deckSize}.`)
  if (engine.ties && engine.ties !== ties) throw new Error(`This model plays ties ${engine.ties}, not ${ties}.`)
  if (engine.prizeOrder && engine.prizeOrder !== prizeOrder) {
    throw new Error(engine.prizeOrder === 'open' ? 'This model plays open-hand games only.' : 'This model does not play open-hand games.')
  }
  return engine
}
