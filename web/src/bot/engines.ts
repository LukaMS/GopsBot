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
import { ExpertEngine } from './exploit'
import { Mlp, parseMlp } from './mlp'
import { modelDeckSize, modelPrizeOrder, modelTies, positionFromObservation, sampleStrategy, searchStrategy } from './search'
import { parsePersonaFile, personaDistribution, playDistribution, type Persona } from './tiers'
import type { BotEngine, EngineVariant } from './types'

export interface TierEngine {
  readonly kind: BotEngine
  /** Cards in the deals this engine plays. */
  readonly deckSize: number
  /** The tie rule a search engine was trained for; absent for engines that play either rule. */
  readonly ties?: TieRule
  /** Whether a search engine plays open-hand games; absent for engines that play either way. */
  readonly prizeOrder?: PrizeOrder
  /** The value network of a search engine, which the coach (`analysis.ts`) reads too. */
  readonly searchModel?: Mlp
  /** Pick a bid. `legalRanks` must be the bot's hand. Stateful engines expect every round of a match in order. */
  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random?: () => number): Rank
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
  constructor(private readonly persona: Persona, readonly deckSize: number) {}

  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number = Math.random): Rank {
    const position = checkHand(observation, legalRanks, this.deckSize)
    const cards = [...position.own].sort((a, b) => a - b)
    return sampleStrategy(cards, personaDistribution(this.persona, cards, position.prize, position.carried), random)
  }
}

class PolicyEngine implements TierEngine {
  readonly kind = 'policy'
  readonly deckSize = 13
  constructor(private readonly mlp: Mlp) {}

  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number = Math.random): Rank {
    checkSize(this.mlp, observation)
    const position = checkHand(observation, legalRanks, this.deckSize)
    const cards = [...position.own].sort((a, b) => a - b)
    const { logits } = this.mlp.forward(observation)
    if (logits.length !== 13) throw new Error('The model returned an invalid action vector.')
    return sampleStrategy(cards, playDistribution(this.mlp.header.play, logits, cards, position.prize, position.carried), random)
  }
}

class SearchEngine implements TierEngine {
  readonly kind = 'search'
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

  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number = Math.random): Rank {
    checkSize(this.mlp, observation)
    const { cards, strategy } = searchStrategy(this.mlp, checkHand(observation, legalRanks, this.deckSize))
    return sampleStrategy(cards, strategy, random)
  }
}

class ExploitEngine implements TierEngine {
  readonly kind = 'exploit'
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

  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number = Math.random): Rank {
    checkSize(this.mlp, observation)
    const { cards, strategy } = this.expert.decide(checkHand(observation, legalRanks, this.deckSize))
    return sampleStrategy(cards, strategy, random)
  }
}

/** Echo: the Expert's engine, starting each match from what the player's history says about them. */
export class AdaptiveEngine implements TierEngine {
  readonly kind = 'adaptive'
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

  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number = Math.random): Rank {
    checkSize(this.mlp, observation)
    const { cards, strategy } = this.expert.decide(checkHand(observation, legalRanks, this.deckSize))
    return sampleStrategy(cards, strategy, random)
  }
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
