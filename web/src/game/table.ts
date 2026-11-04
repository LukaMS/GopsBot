import { RANKS, type MatchState, type Rank, type RoundResult } from './engine'

export const TOTAL_POINTS = RANKS.reduce((sum, rank) => sum + rank, 0)

/** Where each prize card stands, as seen from the table. */
export type PrizeStatus = 'upcoming' | 'current' | 'carried' | 'human' | 'bot' | 'unclaimed'

/**
 * Resolve every prize's status from the played rounds.
 *
 * Tied prizes stay ``carried`` until a later round is won, then belong to that winner.
 * ``current`` is the prize on the table now (null between rounds or after the match).
 * When the match is over, prizes still carried after a final tie are ``unclaimed``.
 */
export function prizeStatuses(history: readonly RoundResult[], current: Rank | null, complete = false): Map<Rank, PrizeStatus> {
  const statuses = new Map<Rank, PrizeStatus>(RANKS.map((rank) => [rank, 'upcoming']))
  let pending: Rank[] = []
  for (const round of history) {
    pending.push(round.prize)
    if (round.winner === 'tie') continue
    for (const prize of pending) statuses.set(prize, round.winner)
    pending = []
  }
  for (const prize of pending) statuses.set(prize, complete ? 'unclaimed' : 'carried')
  if (current !== null) statuses.set(current, 'current')
  return statuses
}

/**
 * Whether the match is already decided. Every point not yet awarded is still in play, and the
 * 91-point total is odd, so a lead can never exactly equal the points left: a player who
 * leads by more than the points left has won outright, and anyone else can still be caught.
 */
export type Outlook = 'open' | 'human-clinched' | 'bot-clinched'

/** Points not yet awarded to either player, including the current prize and any carried pot. */
export function pointsInPlay(humanScore: number, botScore: number): number {
  return TOTAL_POINTS - humanScore - botScore
}

export function matchOutlook(humanScore: number, botScore: number): Outlook {
  const left = pointsInPlay(humanScore, botScore)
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

/** The prizes in the carried pot: those of the trailing run of tied rounds, oldest first. */
export function carriedPrizes(history: readonly RoundResult[]): Rank[] {
  let start = history.length
  while (start > 0 && history[start - 1].winner === 'tie') start -= 1
  return history.slice(start).map((round) => round.prize)
}
