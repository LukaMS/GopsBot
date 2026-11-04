import type { Rank } from './engine'

const KEY_RANKS: Readonly<Record<string, Rank>> = {
  a: 1,
  '1': 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  '0': 10,
  t: 10,
  j: 11,
  q: 12,
  k: 13,
}

/** Map a keyboard key to a card: A or 1, 2–9, T or 0 for ten, J, Q, K. */
export function rankFromKey(key: string): Rank | null {
  return KEY_RANKS[key.toLowerCase()] ?? null
}
