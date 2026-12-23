import { isDeckSize, isPrizeOrder, isTieRule, type DeckSize, type PrizeOrder, type Rank, type TieRule } from '../game/engine'
import { sha256Hex, toHex } from './sha256'

/**
 * The friend-match wire protocol (plan 7.1). Every message is a small JSON object with a `type`.
 * The room's transport puts them in one ordered log and stamps each with a sequence number and the
 * seat that sent it; `session.ts` reduces that log to the match. Nothing here trusts the rival:
 * `parseMessage` turns anything it doesn't recognise into `null`, which the session names a fault.
 *
 * Bump `PROTOCOL_VERSION` for any change a client of the previous version would misread. Both
 * players' `hello` must carry the same version or the session ends in a `version` fault.
 * Version 2 (plan P7.4) added `ready`, and version 3 (plan P7.5) `claim`. Version 4 (plan P7.7) has
 * the messages of version 3, but draws the prizes of a hidden order round by round (`drawPrize`).
 * In version 5 (plan P7.10) a `claim` rests on the room's own word that the other player was gone.
 */
export const PROTOCOL_VERSION = 5

/** The room's creator is the host; the friend who joins is the guest. */
export type Seat = 'host' | 'guest'
export const SEATS: readonly Seat[] = ['host', 'guest']

export function otherSeat(seat: Seat): Seat {
  return seat === 'host' ? 'guest' : 'host'
}

export function isSeat(value: unknown): value is Seat {
  return value === 'host' || value === 'guest'
}

/** The rules of one match; the host chooses them in the lobby. */
export interface MatchRules {
  readonly deckSize: DeckSize
  readonly tieRule: TieRule
  readonly prizeOrder: PrizeOrder
}

export const STANDARD_RULES: MatchRules = { deckSize: 13, tieRule: 'carry', prizeOrder: 'hidden' }

/** Log entries to keep free for a match. One of 13 cards takes 59 from the rematch requests to the last reveal. */
export const MATCH_ENTRIES = 100

/** Display names: up to this many characters, no control characters (plan 7.4). */
export const NAME_LIMIT = 16

export type Message =
  /** First message from each seat. */
  | { readonly type: 'hello'; readonly version: number; readonly name: string }
  /** Host only, in the lobby, until both are ready. A change takes back whatever `ready` was given before it. */
  | ({ readonly type: 'rules' } & MatchRules)
  /** This seat agrees to start under the rules set by log entry `rules` (0: the standard ones). The deal follows once both have. */
  | { readonly type: 'ready'; readonly rules: number }
  /** The seed committer's SHA-256 of its half (`seedCommitHash`). */
  | { readonly type: 'seed-commit'; readonly hash: string }
  /** A seed half: the other seat's after the commit, then the committer's, which must match its commit. */
  | { readonly type: 'seed'; readonly half: string }
  /** A sealed bid for the current round (`bidCommitHash`). */
  | { readonly type: 'commit'; readonly round: number; readonly hash: string }
  /** The bid and nonce behind a commit, sent only once the rival's commit is in the log. */
  | { readonly type: 'reveal'; readonly round: number; readonly bid: number; readonly nonce: string }
  | { readonly type: 'resign' }
  /** The other player has been gone for two minutes, so this seat takes the win. Void unless the log entry's `away` bears it out. */
  | { readonly type: 'claim' }
  /** After a match: this seat wants another. Both must send it. */
  | { readonly type: 'rematch' }

export type MessageType = Message['type']

/** One entry of a room's log. `seq` counts from 1 with no gaps; the transport, not the sender, sets everything but `body`. */
export interface LogEntry {
  readonly seq: number
  readonly from: Seat
  readonly body: unknown
  /** How long the other seat had been disconnected when this was logged, in milliseconds. Absent or 0: it was there, as far as the room knows. */
  readonly away?: number
}

/** How long a player must be gone before the other may claim the win. */
export const CLAIM_AFTER_MS = 2 * 60_000
/** What the log must show for a claim to count: a little less, as two clocks never agree to the second. */
export const CLAIM_PROOF_MS = CLAIM_AFTER_MS - 5_000

const HASH = /^[0-9a-f]{64}$/
/** Nonces and seed halves: 128 random bits as 32 lowercase hex characters. */
const SECRET = /^[0-9a-f]{32}$/
/** Control characters, and the invisible marks that reorder text (so a name can't flip the line it's shown in). */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/

export function isHash(value: unknown): value is string {
  return typeof value === 'string' && HASH.test(value)
}

export function isSecret(value: unknown): value is string {
  return typeof value === 'string' && SECRET.test(value)
}

/** What a player typed, made into a name they can use: invisible characters and spaces around it go, and it is cut to length. */
export function cleanName(typed: string): string {
  const visible = [...typed].filter((char) => !CONTROL.test(char)).join('').trim()
  return [...visible].slice(0, NAME_LIMIT).join('').trim()
}

export function isValidName(value: unknown): value is string {
  return typeof value === 'string' && [...value].length <= NAME_LIMIT && !CONTROL.test(value)
}

function isRound(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1
}

/**
 * The message a log entry's body holds, or `null` if it isn't one this version understands.
 * Fields the message doesn't use are dropped. A bid is checked only for being a whole number;
 * whether the sender still holds that card is the session's check (an `illegal-card` fault).
 */
export function parseMessage(body: unknown): Message | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const raw = body as Record<string, unknown>
  switch (raw.type) {
    case 'hello':
      return Number.isInteger(raw.version) && isValidName(raw.name) ? { type: 'hello', version: raw.version as number, name: raw.name } : null
    case 'rules':
      return isDeckSize(raw.deckSize) && isTieRule(raw.tieRule) && isPrizeOrder(raw.prizeOrder)
        ? { type: 'rules', deckSize: raw.deckSize, tieRule: raw.tieRule, prizeOrder: raw.prizeOrder }
        : null
    case 'ready':
      return Number.isInteger(raw.rules) && (raw.rules as number) >= 0 ? { type: 'ready', rules: raw.rules as number } : null
    case 'seed-commit':
      return isHash(raw.hash) ? { type: 'seed-commit', hash: raw.hash } : null
    case 'seed':
      return isSecret(raw.half) ? { type: 'seed', half: raw.half } : null
    case 'commit':
      return isRound(raw.round) && isHash(raw.hash) ? { type: 'commit', round: raw.round, hash: raw.hash } : null
    case 'reveal':
      return isRound(raw.round) && Number.isInteger(raw.bid) && isSecret(raw.nonce)
        ? { type: 'reveal', round: raw.round, bid: raw.bid as number, nonce: raw.nonce }
        : null
    case 'resign':
      return { type: 'resign' }
    case 'claim':
      return { type: 'claim' }
    case 'rematch':
      return { type: 'rematch' }
    default:
      return null
  }
}

/** The id the hashes bind to: the room and which of its matches (0 for the first, then each rematch). */
export function matchId(room: string, game: number): string {
  return `${room}#${game}`
}

/** A sealed bid: binds the match, round, seat, card and nonce, so a reveal can't change any of them. */
export function bidCommitHash(match: string, round: number, seat: Seat, bid: number, nonce: string): string {
  return sha256Hex(`gops-bid|v${PROTOCOL_VERSION}|${match}|${round}|${seat}|${bid}|${nonce}`)
}

/** The seed committer's commitment to its half of the deal. */
export function seedCommitHash(match: string, half: string): string {
  return sha256Hex(`gops-seed|v${PROTOCOL_VERSION}|${match}|${half}`)
}

/**
 * The deal's seed: the first 32 bits of a hash of both halves, host's first. Neither player alone
 * picks it. It decides the whole prize order of an open hand; a hidden order is only named by it.
 */
export function dealSeed(match: string, hostHalf: string, guestHalf: string): number {
  return Number.parseInt(sha256Hex(`gops-deal|v${PROTOCOL_VERSION}|${match}|${hostHalf}|${guestHalf}`).slice(0, 8), 16) >>> 0
}

/**
 * The next prize of a hidden order (plan P7.7), out of the prizes `left`, ascending. The host's
 * secret comes first: for the first prize (`round` 0) the seed halves, then the nonces of the round
 * just played. Each player's secret was sealed in a commit before either was shown, so nobody can
 * know the prize before both are open, or steer it.
 */
export function drawPrize(match: string, round: number, hostSecret: string, guestSecret: string, left: readonly Rank[]): Rank {
  const draw = Number.parseInt(sha256Hex(`gops-prize|v${PROTOCOL_VERSION}|${match}|${round}|${hostSecret}|${guestSecret}`).slice(0, 8), 16)
  return left[draw % left.length]
}

/** Fills `length` bytes with randomness; tests pass a seeded one. */
export type RandomBytes = (length: number) => Uint8Array

export const cryptoRandom: RandomBytes = (length) => {
  const bytes = new Uint8Array(length)
  globalThis.crypto.getRandomValues(bytes)
  return bytes
}

/** A fresh 128-bit nonce or seed half. */
export function newSecret(random: RandomBytes = cryptoRandom): string {
  return toHex(random(16))
}
