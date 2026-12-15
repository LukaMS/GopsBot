import type { MatchState, MatchWinner } from './engine'

/** The daily deal is always played against the top tier. */
export const DAILY_TIER = 'expert'

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const ROUNDS_PATTERN = /^[WLT]{0,13}$/
const MAX_DAILY_RESULTS = 400

/** One finished daily deal. `rounds` has a letter per round played: W you took the pot, L the bot did, T a tie. */
export interface DailyResult {
  /** Local calendar date, `YYYY-MM-DD`. */
  readonly date: string
  readonly result: MatchWinner
  readonly humanScore: number
  readonly botScore: number
  readonly rounds: string
  /** The player left the deal unfinished; it counts as a loss. */
  readonly forfeit?: boolean
}

export function isDailyKey(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false
  // Reject impossible dates such as 2026-02-31, which the Date constructor would roll over.
  return new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
}

export function isDailyResult(value: unknown): value is DailyResult {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<DailyResult>
  return isDailyKey(item.date) && (item.result === 'human' || item.result === 'bot' || item.result === 'draw')
    && typeof item.humanScore === 'number' && typeof item.botScore === 'number'
    && typeof item.rounds === 'string' && ROUNDS_PATTERN.test(item.rounds)
}

/** Today's key in the player's own calendar, so the deal changes at their midnight. */
export function dailyKey(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

/** The deal for a date: a 32-bit FNV-1a hash of the date, the same on every device. */
export function dailySeed(key: string): number {
  let hash = 0x811c9dc5
  for (const char of `gops-daily:${key}`) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0
  }
  return hash
}

/** The key for the day before or after `key`. Done in UTC on the bare date, so clock changes can't skip a day. */
export function shiftDay(key: string, days: number): string {
  const moved = new Date(`${key}T00:00:00Z`)
  moved.setUTCDate(moved.getUTCDate() + days)
  return moved.toISOString().slice(0, 10)
}

/** A readable date such as "15 Dec", for the card and the shared text. */
export function dailyLabel(key: string): string {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

/** What a finished or abandoned match adds to the daily record. */
export function dailyResultOf(date: string, state: MatchState, forfeit = false): DailyResult | null {
  if (state.phase !== 'complete' && !forfeit) return null
  const rounds = state.history.map((round) => (round.winner === 'human' ? 'W' : round.winner === 'bot' ? 'L' : 'T')).join('')
  return {
    date,
    result: forfeit ? 'bot' : (state.winner ?? 'bot'),
    humanScore: state.humanScore,
    botScore: state.botScore,
    rounds,
    ...(forfeit ? { forfeit: true } : {}),
  }
}

/** Add a result for its date, newest first. The first result of a date stands; later ones are ignored. */
export function withDailyResult(results: readonly DailyResult[], added: DailyResult): readonly DailyResult[] {
  if (results.some((item) => item.date === added.date)) return results
  return [added, ...results].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, MAX_DAILY_RESULTS)
}

export interface DailyStats {
  readonly played: number
  readonly wins: number
  /** Days in a row with a finished deal, ending today, or yesterday while today's is still open. */
  readonly streak: number
  readonly bestStreak: number
}

export function dailyStats(results: readonly DailyResult[], today: string): DailyStats {
  const dates = new Set(results.map((item) => item.date))
  let streak = 0
  for (let day = dates.has(today) ? today : shiftDay(today, -1); dates.has(day); day = shiftDay(day, -1)) streak += 1
  let bestStreak = 0
  let run = 0
  let previous: string | null = null
  for (const date of [...dates].sort()) {
    run = previous !== null && shiftDay(previous, 1) === date ? run + 1 : 1
    bestStreak = Math.max(bestStreak, run)
    previous = date
  }
  return { played: dates.size, wins: results.filter((item) => item.result === 'human').length, streak, bestStreak }
}

const SQUARE = { W: '🟩', L: '🟥', T: '🟨' } as const

/** The share grid: one square per round, with black squares for rounds never played. */
export function dailyGrid(result: DailyResult): string {
  const squares: string[] = [...result.rounds].map((round) => SQUARE[round as keyof typeof SQUARE])
  while (squares.length < 13) squares.push('⬛')
  return squares.join('')
}

/** The page without any query or hash, which is what a shared result links to. */
export function siteLink(href: string): string {
  const url = new URL(href)
  url.search = ''
  url.hash = ''
  return url.toString()
}

/** A plain-words version of the grid for screen readers. */
export function dailyGridDescription(result: DailyResult): string {
  const names = { W: 'won', L: 'lost', T: 'tied' } as const
  return [...result.rounds].map((round, index) => `round ${index + 1} ${names[round as keyof typeof names]}`).join(', ') || 'no rounds played'
}

export function dailyShareText(result: DailyResult, rivalName: string, link: string): string {
  const verdict = result.forfeit ? 'left unfinished' : result.result === 'human' ? 'won' : result.result === 'draw' ? 'drew' : 'lost'
  return [
    `GOPS Daily ${dailyLabel(result.date)} vs ${rivalName}`,
    `${verdict} ${result.humanScore}–${result.botScore}`,
    dailyGrid(result),
    link,
  ].join('\n')
}
