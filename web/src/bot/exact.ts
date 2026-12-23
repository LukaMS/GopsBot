/**
 * The coach's exact solver: the same backward induction as `EndgameSolver`, for wins and losses only
 * and for values only. The bots' solver has to repeat Python's choice of equilibrium step by step;
 * this one only has to be right and fast, so that the coach can solve more of a match exactly.
 *
 * What makes it fast: a flat hash table instead of maps, small matrix games in closed form, a compact
 * simplex without allocation, and the two seats sharing one entry (what a position is worth to one
 * player is the other's loss).
 */
import type { TieRule } from '../game/engine'

const DECK_SIZE = 13
const CARDS: readonly (readonly number[])[] = Array.from({ length: 1 << DECK_SIZE }, (_, mask) => {
  const cards: number[] = []
  for (let index = 0; index < DECK_SIZE; index += 1) if (mask & (1 << index)) cards.push(index + 1)
  return cards
})
const SUMS = Uint8Array.from(CARDS, (cards) => cards.reduce((sum, card) => sum + card, 0))

/** Hands of up to this many cards. With the prizes hidden each card more takes about twelve times as long. */
export const MAX_EXACT_CARDS = 9

/** Positions remembered at most (about 32 MB); beyond it the table starts over. Seven cards need some 80,000. */
const TABLE_LIMIT = 1 << 20

function maskOf(cards: readonly number[]): number {
  return cards.reduce((mask, card) => mask | (1 << (card - 1)), 0)
}

/** The value of a square matrix game for the row player, who maximizes. `a` is read row by row. */
class MatrixValue {
  private readonly tableau = new Float64Array((DECK_SIZE + 1) * (DECK_SIZE + 1))

  value(a: Float64Array, offset: number, n: number): number {
    let lower = -Infinity
    let upper = Infinity
    let smallest = Infinity
    for (let i = 0; i < n; i += 1) {
      let low = Infinity
      let high = -Infinity
      for (let j = 0; j < n; j += 1) {
        const byRow = a[offset + i * n + j]
        const byColumn = a[offset + j * n + i]
        if (byRow < low) low = byRow
        if (byColumn > high) high = byColumn
      }
      if (low > lower) lower = low
      if (high < upper) upper = high
      if (low < smallest) smallest = low
    }
    if (upper - lower <= 1e-12) return lower
    if (n === 2) {
      const [p, q, r, s] = [a[offset], a[offset + 1], a[offset + 2], a[offset + 3]]
      return (p * s - q * r) / (p + s - q - r)
    }
    // Maximize sum(y) with (A + shift) y <= 1, y >= 0: a tableau without the unit columns.
    const t = this.tableau
    const width = n + 1
    const shift = 1 - smallest
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < n; j += 1) t[i * width + j] = a[offset + i * n + j] + shift
      t[i * width + n] = 1
      t[n * width + i] = -1
    }
    t[n * width + n] = 0
    for (let pivots = 0; pivots < 400; pivots += 1) {
      // The steepest column first; after many pivots the lowest index, so that it can't go round in circles.
      let entering = -1
      let best = -1e-12
      for (let j = 0; j < n; j += 1) {
        const cost = t[n * width + j]
        if (cost < best) {
          entering = j
          if (pivots > 60) break
          best = cost
        }
      }
      if (entering < 0) return 1 / t[n * width + n] - shift
      let leaving = -1
      let ratio = Infinity
      for (let i = 0; i < n; i += 1) {
        const entry = t[i * width + entering]
        if (entry > 1e-9 && t[i * width + n] / entry < ratio) {
          ratio = t[i * width + n] / entry
          leaving = i
        }
      }
      if (leaving < 0) break
      const pivot = 1 / t[leaving * width + entering]
      for (let j = 0; j <= n; j += 1) t[leaving * width + j] *= pivot
      t[leaving * width + entering] = pivot
      for (let i = 0; i <= n; i += 1) {
        if (i === leaving) continue
        const factor = t[i * width + entering]
        if (factor === 0) continue
        t[i * width + entering] = 0
        for (let j = 0; j <= n; j += 1) t[i * width + j] -= factor * t[leaving * width + j]
      }
    }
    throw new Error('A matrix game could not be solved.')
  }
}

export class ExactSolver {
  private readonly games = new MatrixValue()
  private readonly relabelled = new Map<number, number>()
  /** One matrix per depth, so that the recursion never allocates. */
  private readonly stack = Array.from({ length: DECK_SIZE + 1 }, (_, n) => new Float64Array(n * n))
  /** A position in two integers: both hands, then the prizes, the carried pot and the margin (never 0). */
  private hands = new Uint32Array(1 << 16)
  private rest = new Uint32Array(1 << 16)
  private values = new Float64Array(1 << 16)
  private count = 0

  /**
   * With `order`, the prizes come in that order and both players know it (an open-order deal).
   * `limit` is how many positions it may remember.
   */
  constructor(private readonly ties: TieRule = 'carry', private readonly order: readonly number[] | null = null, private readonly limit = TABLE_LIMIT) {}

  /**
   * After a reveal: the value (+1 a win, -1 a loss) of every pair of bids under perfect play from
   * there on, rows and columns in ascending card order.
   */
  payoff(own: readonly number[], rival: readonly number[], unrevealed: readonly number[], pot: number, margin: number): number[][] {
    if (own.length !== rival.length || own.length === 0 || own.length > MAX_EXACT_CARDS || unrevealed.length !== own.length - 1) throw new Error('The coach can’t solve this position exactly.')
    const n = own.length
    const flat = new Float64Array(n * n)
    this.fill(flat, maskOf(own), maskOf(rival), maskOf(unrevealed), pot, margin)
    return Array.from({ length: n }, (_, i) => Array.from(flat.subarray(i * n, (i + 1) * n)))
  }

  private fill(into: Float64Array, own: number, rival: number, prizes: number, pot: number, margin: number): void {
    const mine = CARDS[own]
    const theirs = CARDS[rival]
    const carried = this.ties === 'carry' ? pot : 0
    let at = 0
    for (const bid of mine) {
      const ownLeft = own & ~(1 << (bid - 1))
      for (const answer of theirs) {
        const rivalLeft = rival & ~(1 << (answer - 1))
        into[at] = bid > answer
          ? this.value(ownLeft, rivalLeft, prizes, 0, margin + pot)
          : bid < answer ? this.value(ownLeft, rivalLeft, prizes, 0, margin - pot) : this.value(ownLeft, rivalLeft, prizes, carried, margin)
        at += 1
      }
    }
  }

  /** The value before the next prize, drawn from `prizes`, is turned over. */
  private value(own: number, rival: number, prizes: number, carried: number, margin: number): number {
    const left = SUMS[prizes] + carried
    if (margin > left) return 1
    if (-margin > left) return -1
    if (own === 0) return 0
    if ((own & (own - 1)) === 0) {
      const last = own > rival ? margin + left : own < rival ? margin - left : margin
      return last > 0 ? 1 : last < 0 ? -1 : 0
    }
    const hands = this.relabel(own, rival)
    let a = Math.floor(hands / 8192)
    let b = hands & 8191
    // The same position from the other seat is worth the opposite.
    let sign = 1
    if (margin < 0 || (margin === 0 && a < b)) {
      const swap = a
      a = b
      b = swap
      margin = -margin
      sign = -1
    }
    if (a === b && margin === 0) return 0
    const both = a * 8192 + b
    const rest = (prizes * 128 + carried) * 128 + margin + 1
    let slot = this.find(both, rest)
    if (this.rest[slot] !== 0) return sign * this.values[slot]
    const n = CARDS[prizes].length
    const reveals = this.order ? this.order.filter((prize) => prizes & (1 << (prize - 1))).slice(0, 1) : CARDS[prizes]
    const matrix = this.stack[n]
    let total = 0
    for (const prize of reveals) {
      this.fill(matrix, a, b, prizes & ~(1 << (prize - 1)), carried + prize, margin)
      total += this.games.value(matrix, 0, n)
    }
    const result = total / reveals.length
    if (this.count * 2 >= this.rest.length) this.grow()
    slot = this.find(both, rest)
    this.hands[slot] = both
    this.rest[slot] = rest
    this.values[slot] = result
    this.count += 1
    return sign * result
  }

  /** The slot that holds this position, or the empty one where it belongs. */
  private find(both: number, rest: number): number {
    const mask = this.rest.length - 1
    let mix = Math.imul(both, 0x9e3779b1) ^ Math.imul(rest, 0x85ebca6b)
    mix = Math.imul(mix ^ (mix >>> 15), 0x2c1b3c6d)
    let slot = (mix ^ (mix >>> 13)) & mask
    while (this.rest[slot] !== 0 && (this.rest[slot] !== rest || this.hands[slot] !== both)) slot = (slot + 1) & mask
    return slot
  }

  private grow(): void {
    const { hands, rest, values } = this
    const full = rest.length >= this.limit * 2
    const size = full ? rest.length : rest.length * 2
    this.hands = new Uint32Array(size)
    this.rest = new Uint32Array(size)
    this.values = new Float64Array(size)
    if (full) {
      this.count = 0
      return
    }
    for (let index = 0; index < rest.length; index += 1) {
      if (rest[index] === 0) continue
      const slot = this.find(hands[index], rest[index])
      this.hands[slot] = hands[index]
      this.rest[slot] = rest[index]
      this.values[slot] = values[index]
    }
  }

  /** Bids only matter through comparisons, so both hands are renumbered by rank in their union. */
  private relabel(own: number, rival: number): number {
    const id = own * 8192 + rival
    const known = this.relabelled.get(id)
    if (known !== undefined) return known
    let a = 0
    let b = 0
    let rank = 0
    for (let bit = 1; bit < 8192; bit <<= 1) {
      if (!((own | rival) & bit)) continue
      if (own & bit) a |= 1 << rank
      if (rival & bit) b |= 1 << rank
      rank += 1
    }
    const result = a * 8192 + b
    this.relabelled.set(id, result)
    return result
  }
}
