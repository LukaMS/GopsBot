/**
 * What a bid gave away. The page and the bot worker both need this, so it stands apart from the
 * solver, which only the worker loads.
 */

/** The chance to win with the card the coach would have played, and with the bid that was made. */
export interface ChancePair {
  readonly better: number
  readonly bid: number
}

/**
 * The smallest loss worth calling an error. Below 3 points of win chance the coach can't tell a small
 * error from its own (`training/reports/coach-v4/`).
 */
export const SMALLEST_ERROR = 0.03

/** The smaller loss of the coach's two measures. */
export function bidLoss({ perfect, expected }: { readonly perfect: ChancePair; readonly expected: ChancePair }): number {
  return Math.max(0, Math.min(perfect.better - perfect.bid, expected.better - expected.bid))
}
