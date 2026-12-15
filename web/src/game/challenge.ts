import { PERSONAS } from './personas'
import { FULL_DECK, isDeckSize, type DeckSize, type Difficulty } from './engine'

/** A deal to play against a tier, as shared in a challenge link (`?seed=…&tier=…`, plus `&cards=9` or `7` for a quick game). */
export interface Challenge {
  readonly seed: number
  readonly tier: Difficulty
  /** A quick game's deck size (plan 6.7); absent for the full game. */
  readonly deckSize?: DeckSize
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
  const cardsText = params.get('cards')
  if (cardsText === null) return { seed, tier: tier as Difficulty }
  const deckSize = Number(cardsText)
  // Echo plays full games only, so a quick Echo link is as broken as any other bad value.
  if (!/^\d+$/.test(cardsText) || !isDeckSize(deckSize) || (deckSize !== FULL_DECK && tier === 'adaptive')) return null
  return deckSize === FULL_DECK ? { seed, tier: tier as Difficulty } : { seed, tier: tier as Difficulty, deckSize }
}

/** The same page with the challenge in its query, dropping any other query and the hash. */
export function challengeUrl(currentHref: string, challenge: Challenge): string {
  const url = new URL(currentHref)
  const params = new URLSearchParams({ seed: String(challenge.seed), tier: challenge.tier })
  if (challenge.deckSize && challenge.deckSize !== FULL_DECK) params.set('cards', String(challenge.deckSize))
  url.search = params.toString()
  url.hash = ''
  return url.toString()
}
