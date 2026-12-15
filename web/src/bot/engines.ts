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
 */
import type { Rank } from '../game/engine'
import type { PlayerBid } from '../game/habits'
import { PlayerProfile } from './adaptive'
import { ExpertEngine } from './exploit'
import { Mlp, parseMlp } from './mlp'
import { positionFromObservation, sampleStrategy, searchStrategy } from './search'
import { parsePersonaFile, personaDistribution, playDistribution, type Persona } from './tiers'
import type { BotEngine, EngineVariant } from './types'

export interface TierEngine {
  readonly kind: BotEngine
  /** The value network of a search engine, which the coach (`analysis.ts`) reads too. */
  readonly searchModel?: Mlp
  /** Pick a bid. `legalRanks` must be the bot's hand. Stateful engines expect every round of a match in order. */
  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random?: () => number): Rank
}

const GMLP_MAGIC = [0x47, 0x4d, 0x4c, 0x50]

function checkSize(mlp: Mlp, observation: ArrayLike<number>): void {
  if (observation.length !== mlp.observationSize) throw new Error(`The model expects ${mlp.observationSize} inputs but got ${observation.length}.`)
}

function checkHand(observation: ArrayLike<number>, legalRanks: readonly Rank[]) {
  const position = positionFromObservation(observation)
  const legal = new Set(legalRanks)
  if (legal.size !== position.own.length || position.own.some((card) => !legal.has(card))) {
    throw new Error('The legal bids do not match the bot hand in the observation.')
  }
  return position
}

class PersonaEngine implements TierEngine {
  readonly kind = 'persona'
  constructor(private readonly persona: Persona) {}

  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number = Math.random): Rank {
    const position = checkHand(observation, legalRanks)
    const cards = [...position.own].sort((a, b) => a - b)
    return sampleStrategy(cards, personaDistribution(this.persona, cards, position.prize, position.carried), random)
  }
}

class PolicyEngine implements TierEngine {
  readonly kind = 'policy'
  constructor(private readonly mlp: Mlp) {}

  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number = Math.random): Rank {
    checkSize(this.mlp, observation)
    const position = checkHand(observation, legalRanks)
    const cards = [...position.own].sort((a, b) => a - b)
    const { logits } = this.mlp.forward(observation)
    if (logits.length !== 13) throw new Error('The model returned an invalid action vector.')
    return sampleStrategy(cards, playDistribution(this.mlp.header.play, logits, cards, position.prize, position.carried), random)
  }
}

class SearchEngine implements TierEngine {
  readonly kind = 'search'
  constructor(private readonly mlp: Mlp) {}

  get searchModel(): Mlp {
    return this.mlp
  }

  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number = Math.random): Rank {
    checkSize(this.mlp, observation)
    const { cards, strategy } = searchStrategy(this.mlp, checkHand(observation, legalRanks))
    return sampleStrategy(cards, strategy, random)
  }
}

class ExploitEngine implements TierEngine {
  readonly kind = 'exploit'
  private readonly expert: ExpertEngine
  constructor(private readonly mlp: Mlp) {
    this.expert = new ExpertEngine(mlp)
  }

  get searchModel(): Mlp {
    return this.mlp
  }

  choose(observation: ArrayLike<number>, legalRanks: readonly Rank[], random: () => number = Math.random): Rank {
    checkSize(this.mlp, observation)
    const { cards, strategy } = this.expert.decide(checkHand(observation, legalRanks))
    return sampleStrategy(cards, strategy, random)
  }
}

/** Echo: the Expert's engine, starting each match from what the player's history says about them. */
export class AdaptiveEngine implements TierEngine {
  readonly kind = 'adaptive'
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
    const { cards, strategy } = this.expert.decide(checkHand(observation, legalRanks))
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

/** Build the engine a downloaded tier file describes. With `variant` 'adaptive' the file must be an Expert's. */
export function createEngine(data: ArrayBuffer, variant?: EngineVariant): TierEngine {
  const bytes = new Uint8Array(data)
  if (variant === 'adaptive') {
    const mlp = bytes.length >= 4 && GMLP_MAGIC.every((value, index) => bytes[index] === value) ? parseMlp(data) : null
    if (!mlp?.header.search?.exploit) throw new Error('The adaptive rival needs an Expert model.')
    return new AdaptiveEngine(mlp)
  }
  if (bytes.length >= 4 && GMLP_MAGIC.every((value, index) => bytes[index] === value)) return engineForModel(parseMlp(data))
  return new PersonaEngine(parsePersonaFile(new TextDecoder().decode(bytes)))
}
