import { PERSONAS } from './personas'
import { FULL_DECK, isDeckSize, type DeckSize, type Difficulty, type PrizeOrder, type TieRule } from './engine'

/**
 * A deal to play against a tier, as shared in a challenge link (`?seed=…&tier=…`, plus `&cards=9` or
 * `7` for a quick game, `&ties=discard` under the "ties discard" rule and `&order=open` for open hand).
 */
export interface Challenge {
  readonly seed: number
  readonly tier: Difficulty
  /** A quick game's deck size (plan 6.7); absent for the full game. */
  readonly deckSize?: DeckSize
  /** `discard` under the "ties discard" rule (plan 6.7); absent under the standard rule. */
  readonly tieRule?: TieRule
  /** `open` when the prize order is face up (plan 6.7, open hand); absent when hidden. */
  readonly prizeOrder?: PrizeOrder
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
  const tiesText = params.get('ties')
  const cards = cardsText === null ? FULL_DECK : Number(cardsText)
  if (cardsText !== null && !/^\d+$/.test(cardsText)) return null
  if (!isDeckSize(cards)) return null
  const deckSize: DeckSize = cards
  if (tiesText !== null && tiesText !== 'carry' && tiesText !== 'discard') return null
  const discard = tiesText === 'discard'
  const orderText = params.get('order')
  if (orderText !== null && orderText !== 'hidden' && orderText !== 'open') return null
  const open = orderText === 'open'
  // Echo plays full standard games only, so a quick, discard or open-hand Echo link is as broken as any other bad value.
  if (tier === 'adaptive' && (deckSize !== FULL_DECK || discard || open)) return null
  return {
    seed,
    tier: tier as Difficulty,
    ...(deckSize !== FULL_DECK ? { deckSize } : {}),
    ...(discard ? { tieRule: 'discard' as const } : {}),
    ...(open ? { prizeOrder: 'open' as const } : {}),
  }
}

/** The same page with the challenge in its query, dropping any other query and the hash. */
export function challengeUrl(currentHref: string, challenge: Challenge): string {
  const url = new URL(currentHref)
  const params = new URLSearchParams({ seed: String(challenge.seed), tier: challenge.tier })
  if (challenge.deckSize && challenge.deckSize !== FULL_DECK) params.set('cards', String(challenge.deckSize))
  if (challenge.tieRule === 'discard') params.set('ties', 'discard')
  if (challenge.prizeOrder === 'open') params.set('order', 'open')
  url.search = params.toString()
  url.hash = ''
  return url.toString()
}
