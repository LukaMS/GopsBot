import { deckRanks, FULL_DECK, totalPoints, type MatchState, type Rank, type RoundResult } from './engine'

/** Points in a full 13-card deal. Quick games have fewer: see `totalPoints`. */
export const TOTAL_POINTS = totalPoints(FULL_DECK)

/** Where each prize card stands, as seen from the table. */
export type PrizeStatus = 'upcoming' | 'current' | 'carried' | 'human' | 'bot' | 'unclaimed' | 'discarded'

/**
 * Resolve every prize's status from the played rounds.
 *
 * Tied prizes stay ``carried`` until a later round is won, then belong to that winner.
 * ``current`` is the prize on the table now (null between rounds or after the match).
 * When the match is over, prizes still carried after a final tie are ``unclaimed``. Under the
 * "ties discard" rule (plan 6.7) a tied prize is ``discarded`` at once.
 */
export function prizeStatuses(history: readonly RoundResult[], current: Rank | null, complete = false, deckSize: number = FULL_DECK): Map<Rank, PrizeStatus> {
  const statuses = new Map<Rank, PrizeStatus>(deckRanks(deckSize).map((rank) => [rank, 'upcoming']))
  let pending: Rank[] = []
  for (const round of history) {
    pending.push(round.prize)
    if (isDiscard(round)) {
      for (const prize of pending) statuses.set(prize, 'discarded')
      pending = []
      continue
    }
    if (round.winner === 'tie') continue
    for (const prize of pending) statuses.set(prize, round.winner)
    pending = []
  }
  for (const prize of pending) statuses.set(prize, complete ? 'unclaimed' : 'carried')
  if (current !== null) statuses.set(current, 'current')
  return statuses
}

/**
 * Whether the match is already decided. Every point not yet awarded is still in play, so a
 * player who leads by more than the points left has won outright. A lead equal to the points
 * left (possible only when the total is even, as in the 7-card game's 28) can still end in a
 * draw, so it stays open.
 */
export type Outlook = 'open' | 'human-clinched' | 'bot-clinched'

/** A tie whose pot was thrown away (the "ties discard" rule) rather than carried. */
function isDiscard(round: RoundResult): boolean {
  return round.winner === 'tie' && round.carriedAfter === 0
}

/** Points lost to discarded ties: nobody can win them any more. Always 0 under the standard rule. */
export function discardedPoints(history: readonly RoundResult[]): number {
  return history.reduce((sum, round) => sum + (isDiscard(round) ? round.potValue : 0), 0)
}

/**
 * Points not yet awarded to either player, including the current prize and any carried pot.
 * `discarded` (see `discardedPoints`) is what ties have thrown away under the "ties discard" rule.
 */
export function pointsInPlay(humanScore: number, botScore: number, deckSize: number = FULL_DECK, discarded = 0): number {
  return totalPoints(deckSize) - humanScore - botScore - discarded
}

export function matchOutlook(humanScore: number, botScore: number, deckSize: number = FULL_DECK, discarded = 0): Outlook {
  const left = pointsInPlay(humanScore, botScore, deckSize, discarded)
  const lead = humanScore - botScore
  if (lead > left) return 'human-clinched'
  if (-lead > left) return 'bot-clinched'
  return 'open'
}

export const OUTLOOK_COPY: Record<Exclude<Outlook, 'open'>, string> = {
  'human-clinched': 'You have clinched it',
  'bot-clinched': 'The bot has clinched it',
}

/** Scores as they stood before the most recent round was played. */
export function scoresBeforeLastRound(state: MatchState): { humanScore: number; botScore: number } {
  const previous = state.history.at(-2)
  return { humanScore: previous?.humanScore ?? 0, botScore: previous?.botScore ?? 0 }
}

/** The prizes in the carried pot: those of the trailing run of carried ties, oldest first (none when ties discard). */
export function carriedPrizes(history: readonly RoundResult[]): Rank[] {
  let start = history.length
  while (start > 0 && history[start - 1].winner === 'tie' && history[start - 1].carriedAfter > 0) start -= 1
  return history.slice(start).map((round) => round.prize)
}
