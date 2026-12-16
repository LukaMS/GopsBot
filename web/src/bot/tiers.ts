/**
 * The persona and policy tiers (plan 2.3): the TS twins of `PersonaAgent`, `TierPolicyAgent` and
 * `persona_probabilities` in `training/gops_rl/tiers.py`, checked against them by
 * `contracts/fixtures/tier-parity.json`.
 *
 * - A **persona** (Beginner) aims at `prize + carryWeight x carried pot + offset` with Gaussian noise, plays
 *   the legal card nearest the aim, and with probability `waste` throws away one of its
 *   `wasteCards` highest cards instead. The offset (plan 6.12, 0 when absent) lets the ties-discard
 *   ladders bid a little over the prize.
 * - A **policy tier** (Casual, Skilled) samples a policy network at a temperature, optionally mixed
 *   with a persona: `(1 - personaWeight) softmax(logits / T) + personaWeight persona`.
 */
import type { Rank } from '../game/engine'
import type { PlayHeader } from './mlp'

export type Persona = NonNullable<PlayHeader['persona']>
export type { PlayHeader }

export const PERSONA_FORMAT = 'gops-persona'

const SQRT_HALF = Math.SQRT1_2
const INV_SQRT_PI = 1 / Math.sqrt(Math.PI)

/** erfc to about 1e-16 absolute: a positive-term series below 2.5, a continued fraction above. */
function erfc(z: number): number {
  if (Number.isNaN(z)) return Number.NaN
  if (z === Infinity) return 0
  if (z === -Infinity) return 2
  if (z < 0) return 2 - erfc(-z)
  if (z < 2.5) {
    // erf z = 2/sqrt(pi) e^(-z^2) sum 2^n z^(2n+1) / (1 * 3 * ... * (2n+1)), with no cancellation.
    const square = z * z
    let term = z
    let sum = z
    for (let n = 1; n < 200; n += 1) {
      term *= (2 * square) / (2 * n + 1)
      sum += term
      if (term < sum * 1e-17) break
    }
    return 1 - 2 * INV_SQRT_PI * Math.exp(-square) * sum
  }
  // erfc z = e^(-z^2)/sqrt(pi) / (z + (1/2) / (z + 1 / (z + (3/2) / (z + ...)))), evaluated backwards.
  let fraction = z
  for (let n = 120; n >= 1; n -= 1) fraction = z + n / 2 / fraction
  return (INV_SQRT_PI * Math.exp(-z * z)) / fraction
}

/** The standard normal CDF. */
export function normalCdf(x: number): number {
  return 0.5 * erfc(-x * SQRT_HALF)
}

export function validatePersona(persona: Persona): Persona {
  const { noise, carryWeight, waste, wasteCards, offset = 0 } = persona
  if (!(noise > 0) || !Number.isFinite(carryWeight) || !Number.isFinite(offset) || !(waste >= 0 && waste <= 1) || !Number.isInteger(wasteCards) || wasteCards < 1 || wasteCards > 13) {
    throw new Error('The persona settings are invalid.')
  }
  return persona
}

/** Read a persona tier file (`{"format": "gops-persona", "formatVersion": 1, "persona": {...}}`). */
export function parsePersonaFile(text: string): Persona {
  let payload: { format?: unknown; formatVersion?: unknown; persona?: Persona }
  try {
    payload = JSON.parse(text) as typeof payload
  } catch {
    throw new Error('The bot file is not a GOPS model.')
  }
  if (payload.format !== PERSONA_FORMAT || payload.formatVersion !== 1 || !payload.persona) throw new Error('The bot file is not a GOPS model.')
  return validatePersona(payload.persona)
}

/** The persona's chance of bidding each of `cards` (ascending legal cards). */
export function personaDistribution(persona: Persona, cards: readonly number[], prize: number, carried: number): Float64Array {
  const count = cards.length
  const result = new Float64Array(count)
  const aim = prize + persona.carryWeight * carried + (persona.offset ?? 0)
  let lower = 0
  for (let i = 0; i < count; i += 1) {
    const upper = i + 1 < count ? normalCdf(((cards[i] + cards[i + 1]) / 2 - aim) / persona.noise) : 1
    result[i] = (1 - persona.waste) * (upper - lower)
    lower = upper
  }
  const top = Math.min(persona.wasteCards, count)
  for (let i = count - top; i < count; i += 1) result[i] += persona.waste / top
  return result
}

/** `softmax(logits / temperature)` over `cards`, in float64. */
export function policyDistribution(logits: ArrayLike<number>, cards: readonly number[], temperature: number): Float64Array {
  const scaled = cards.map((card) => logits[card - 1] / temperature)
  const maximum = Math.max(...scaled)
  const weights = scaled.map((value) => Math.exp(value - maximum))
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  return Float64Array.from(weights, (weight) => weight / total)
}

/** A policy tier's distribution: the network at its temperature, mixed with its persona. */
export function playDistribution(play: PlayHeader | undefined, logits: ArrayLike<number>, cards: readonly Rank[], prize: number, carried: number): Float64Array {
  const temperature = play?.temperature ?? 1
  if (!(temperature > 0)) throw new Error('The policy temperature must be positive.')
  const result = policyDistribution(logits, cards, temperature)
  const weight = play?.personaWeight ?? 0
  if (weight > 0) {
    if (!play?.persona || weight > 1) throw new Error('The policy persona mix is invalid.')
    const persona = personaDistribution(validatePersona(play.persona), cards, prize, carried)
    for (let i = 0; i < result.length; i += 1) result[i] = (1 - weight) * result[i] + weight * persona[i]
  }
  return result
}
