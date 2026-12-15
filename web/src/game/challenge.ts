import { PERSONAS } from './personas'
import type { Difficulty } from './engine'

/** A deal to play against a tier, as shared in a challenge link (`?seed=…&tier=…`). */
export interface Challenge {
  readonly seed: number
  readonly tier: Difficulty
}

const MAX_SEED = 0xffffffff
const TIERS: readonly string[] = PERSONAS.map((persona) => persona.id)

/**
 * Read a challenge from a query string such as `?seed=42&tier=casual`. Anything missing or out of
 * range gives `null`, so a mangled link just opens the normal home screen.
 */
export function parseChallenge(search: string): Challenge | null {
  const params = new URLSearchParams(search)
  const seedText = params.get('seed')
  const tier = params.get('tier')
  if (seedText === null || tier === null || !/^\d+$/.test(seedText)) return null
  const seed = Number(seedText)
  if (!Number.isSafeInteger(seed) || seed > MAX_SEED || !TIERS.includes(tier)) return null
  return { seed, tier: tier as Difficulty }
}

/** The same page with the challenge in its query, dropping any other query and the hash. */
export function challengeUrl(currentHref: string, challenge: Challenge): string {
  const url = new URL(currentHref)
  url.search = new URLSearchParams({ seed: String(challenge.seed), tier: challenge.tier }).toString()
  url.hash = ''
  return url.toString()
}
