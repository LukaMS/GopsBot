import { applyBidPair, dealOf, deckRanks, startDrawnMatch, startMatch, type MatchState, type Rank } from '../game/engine'
import {
  PROTOCOL_VERSION,
  STANDARD_RULES,
  bidCommitHash,
  dealSeed,
  drawPrize,
  isSeat,
  matchId,
  otherSeat,
  parseMessage,
  seedCommitHash,
  type LogEntry,
  type MatchRules,
  type Message,
  type Seat,
} from './protocol'

/**
 * The friend-match session (plan 7.1): a pure reducer from a room's ordered message log to the
 * state of the match, and a view of that state for one seat with its own secrets.
 *
 * Both browsers reduce the same log, so they reach the same `SessionState`. The rules engine runs
 * unchanged: the shared state keeps the match with the host in the engine's `human` seat, and
 * `viewSession` rebuilds it with the viewer in that seat.
 *
 * A message that breaks the protocol ends the session in a named fault and is never applied, so a
 * cheat or a bug can stop a match but can't change its score. Faults are final.
 */

export type FaultCode =
  /** Not a message this protocol version understands. */
  | 'malformed'
  /** The two players run different protocol versions. */
  | 'version'
  /** A message only the other seat may send (rules from the guest, the other seat's seed role). */
  | 'wrong-seat'
  /** A message that doesn't fit the session's phase (a bid in the lobby, rules once the deal is sealed). */
  | 'out-of-turn'
  /** A second hello, commit, reveal, seed or rematch where only one is allowed. */
  | 'repeated'
  /** A commit or reveal for a round other than the one being played. */
  | 'wrong-round'
  /** A reveal sent before both commits of its round were in the log. */
  | 'early-reveal'
  /** A reveal that doesn't match its commit. */
  | 'bad-reveal'
  /** A revealed card the sender doesn't hold. */
  | 'illegal-card'
  /** A seed half that doesn't match its commit. */
  | 'bad-seed'
  /** The log skipped a sequence number, or named no seat: a transport bug. */
  | 'gap'

export interface Fault {
  readonly code: FaultCode
  /** Who broke the protocol; `null` for transport faults and version mismatches (neither side is "wrong"). */
  readonly seat: Seat | null
  readonly seq: number
  readonly detail: string
}

export interface PlayerInfo {
  readonly name: string
  readonly version: number
}

export type Outcome = { readonly winner: Seat | 'draw'; readonly by: 'score' } | { readonly winner: Seat; readonly by: 'resign' | 'claim' }

export interface BidPair {
  readonly host: Rank
  readonly guest: Rank
}

/** A finished match of the room, kept for the record and the coach (7.6). */
export interface GameResult {
  readonly game: number
  readonly seed: number
  readonly rules: MatchRules
  /** The prizes turned over, in order. For a hidden order they are the only record of the deal (plan P7.7). */
  readonly prizes: readonly Rank[]
  readonly bids: readonly BidPair[]
  readonly hostScore: number
  readonly guestScore: number
  readonly outcome: Outcome
}

type BySeat<T> = { readonly host: T; readonly guest: T }

export type SessionStatus = 'lobby' | 'playing' | 'finished' | 'fault'

export interface SessionState {
  readonly room: string
  readonly status: SessionStatus
  /** The last log entry applied. */
  readonly seq: number
  /** The last entry each seat sent. */
  readonly heard: BySeat<number>
  readonly players: BySeat<PlayerInfo | null>
  readonly rules: MatchRules
  /** The log entry that set the rules; 0 while they are the standard ones nobody chose. */
  readonly rulesSeq: number
  /** Who has agreed to start under these rules. Once both have, the rules are fixed and the deal goes ahead. */
  readonly ready: BySeat<boolean>
  /** Which match of the room: 0, then one more for each rematch. */
  readonly game: number
  /** Commits to its seed half first: the host in even games, the guest in odd ones (rematches swap roles). */
  readonly committer: Seat
  readonly seedCommit: string | null
  readonly seedHalves: BySeat<string | null>
  readonly seed: number | null
  /** The match with the host in the engine's `human` seat. */
  readonly match: MatchState | null
  readonly bids: readonly BidPair[]
  /** The current round's commits and reveals. */
  readonly commits: BySeat<string | null>
  readonly reveals: BySeat<Rank | null>
  /** The nonces that came with the reveals; together they draw the next prize of a hidden order. */
  readonly nonces: BySeat<string | null>
  readonly outcome: Outcome | null
  readonly rematch: BySeat<boolean>
  readonly results: readonly GameResult[]
  readonly fault: Fault | null
}

const NOBODY = { host: null, guest: null } as const
const NEITHER = { host: false, guest: false } as const

export function initialSession(room: string): SessionState {
  return {
    room,
    status: 'lobby',
    seq: 0,
    heard: { host: 0, guest: 0 },
    players: NOBODY,
    rules: STANDARD_RULES,
    rulesSeq: 0,
    ready: NEITHER,
    game: 0,
    committer: 'host',
    seedCommit: null,
    seedHalves: NOBODY,
    seed: null,
    match: null,
    bids: [],
    commits: NOBODY,
    reveals: NOBODY,
    nonces: NOBODY,
    outcome: null,
    rematch: NEITHER,
    results: [],
    fault: null,
  }
}

function withSeat<T>(values: BySeat<T>, seat: Seat, value: T): BySeat<T> {
  return seat === 'host' ? { host: value, guest: values.guest } : { host: values.host, guest: value }
}

/** The cards a seat still holds, from the host-perspective match. */
export function handOf(match: MatchState, seat: Seat): readonly Rank[] {
  return seat === 'host' ? match.remainingHumanBids : match.remainingBotBids
}

class ProtocolFault extends Error {
  constructor(
    readonly code: FaultCode,
    readonly seat: Seat | null,
    readonly detail: string,
  ) {
    super(detail)
  }
}

function fail(code: FaultCode, seat: Seat | null, detail: string): never {
  throw new ProtocolFault(code, seat, detail)
}

function currentMatchId(state: SessionState): string {
  return matchId(state.room, state.game)
}

/**
 * Applies one log entry. An entry at or below `state.seq` was already applied (a transport may
 * deliver it again after a reconnect) and changes nothing. Any protocol break gives the fault state.
 */
export function step(state: SessionState, entry: LogEntry): SessionState {
  if (state.status === 'fault' || entry.seq <= state.seq) return state
  try {
    if (entry.seq !== state.seq + 1) fail('gap', null, `The log jumped from ${state.seq} to ${entry.seq}.`)
    if (!isSeat(entry.from)) fail('gap', null, 'A log entry named no seat.')
    const message = parseMessage(entry.body)
    if (!message) fail('malformed', entry.from, 'A message this version does not understand.')
    return { ...apply(state, entry.from, message, entry.seq), seq: entry.seq, heard: withSeat(state.heard, entry.from, entry.seq) }
  } catch (error) {
    if (!(error instanceof ProtocolFault)) throw error
    return { ...state, status: 'fault', seq: entry.seq, fault: { code: error.code, seat: error.seat, seq: entry.seq, detail: error.detail } }
  }
}

/** Reduces a whole log, in order, from a fresh session. */
export function replay(room: string, log: Iterable<LogEntry>): SessionState {
  let state = initialSession(room)
  for (const entry of log) state = step(state, entry)
  return state
}

/** Both players have agreed to the rules, so the deal goes ahead. */
export function isAgreed(state: SessionState): boolean {
  return state.ready.host && state.ready.guest
}

function apply(state: SessionState, from: Seat, message: Message, seq: number): SessionState {
  if (message.type === 'hello') {
    if (state.players[from]) fail('repeated', from, 'A second hello.')
    if (message.version !== PROTOCOL_VERSION) {
      fail('version', null, `The ${from} runs protocol version ${message.version}; this app runs ${PROTOCOL_VERSION}.`)
    }
    return { ...state, players: withSeat(state.players, from, { name: message.name, version: message.version }) }
  }
  if (!state.players[from]) fail('out-of-turn', from, `A ${message.type} message before the sender's hello.`)
  // A move that crossed a resignation or a claim on the wire changes nothing.
  const cutShort = state.outcome !== null && state.outcome.by !== 'score'
  if (cutShort && (message.type === 'commit' || message.type === 'reveal' || message.type === 'resign' || message.type === 'claim')) return state

  switch (message.type) {
    case 'rules':
      if (from !== 'host') fail('wrong-seat', from, 'Only the host sets the rules.')
      if (state.status !== 'lobby') fail('out-of-turn', from, 'The rules can change only in the lobby.')
      // The change crossed the second "ready" on the wire: both had agreed to the old rules, so those stand.
      if (isAgreed(state)) return state
      return { ...state, rules: { deckSize: message.deckSize, tieRule: message.tieRule, prizeOrder: message.prizeOrder }, rulesSeq: seq, ready: NEITHER }

    case 'ready':
      if (state.status !== 'lobby') fail('out-of-turn', from, 'Ready outside the lobby.')
      if (!state.players[otherSeat(from)]) fail('out-of-turn', from, 'Ready before both players arrived.')
      if (message.rules > state.rulesSeq) fail('out-of-turn', from, 'Ready for rules that were never set.')
      // It crossed a change of the rules on the wire, and nobody may be held to rules they haven't seen.
      if (message.rules < state.rulesSeq) return state
      return { ...state, ready: withSeat(state.ready, from, true) }

    case 'seed-commit':
      if (state.status !== 'lobby') fail('out-of-turn', from, 'A seed commit outside the lobby.')
      if (from !== state.committer) fail('wrong-seat', from, `The ${state.committer} commits to the seed in this match.`)
      if (state.seedCommit) fail('repeated', from, 'A second seed commit.')
      if (!isAgreed(state)) fail('out-of-turn', from, 'A seed commit before both players were ready.')
      return { ...state, seedCommit: message.hash }

    case 'seed':
      return applySeed(state, from, message.half)

    case 'commit': {
      if (state.status !== 'playing' || !state.match) fail('out-of-turn', from, 'A bid outside a match.')
      if (message.round !== state.match.round) fail('wrong-round', from, `A commit for round ${message.round} in round ${state.match.round}.`)
      if (state.commits[from]) fail('repeated', from, `A second commit in round ${message.round}.`)
      return { ...state, commits: withSeat(state.commits, from, message.hash) }
    }

    case 'reveal':
      return applyReveal(state, from, message.round, message.bid, message.nonce)

    case 'resign': {
      if (state.status !== 'playing' || !state.match) fail('out-of-turn', from, 'A resignation outside a match.')
      return finish(state, { winner: otherSeat(from), by: 'resign' })
    }

    case 'claim':
      if (message.after > state.seq) fail('out-of-turn', from, 'A claim that names an entry the log does not have.')
      // The other player was back before the claim arrived, or the last round was already over.
      if (state.heard[otherSeat(from)] > message.after || state.status === 'finished') return state
      if (state.status !== 'playing') fail('out-of-turn', from, 'A claim outside a match.')
      return finish(state, { winner: from, by: 'claim' })

    case 'rematch':
      if (state.status !== 'finished') fail('out-of-turn', from, 'A rematch request before the match ended.')
      if (state.rematch[from]) fail('repeated', from, 'A second rematch request.')
      if (!state.rematch[otherSeat(from)]) return { ...state, rematch: withSeat(state.rematch, from, true) }
      return {
        ...state,
        status: 'lobby',
        ready: NEITHER,
        game: state.game + 1,
        committer: otherSeat(state.committer),
        seedCommit: null,
        seedHalves: NOBODY,
        seed: null,
        match: null,
        bids: [],
        commits: NOBODY,
        reveals: NOBODY,
        nonces: NOBODY,
        outcome: null,
        rematch: NEITHER,
      }
  }
}

function applySeed(state: SessionState, from: Seat, half: string): SessionState {
  if (state.status !== 'lobby' || !state.seedCommit) fail('out-of-turn', from, 'A seed half before the seed commit.')
  if (state.seedHalves[from]) fail('repeated', from, 'A second seed half.')
  const halves = withSeat(state.seedHalves, from, half)
  if (from !== state.committer) return { ...state, seedHalves: halves }

  // The committer reveals last, so it couldn't choose its half knowing the other.
  if (!state.seedHalves[otherSeat(from)]) fail('out-of-turn', from, 'The seed committer revealed its half before the other half arrived.')
  if (seedCommitHash(currentMatchId(state), half) !== state.seedCommit) fail('bad-seed', from, 'The seed half does not match its commit.')
  const [id, hostHalf, guestHalf] = [currentMatchId(state), halves.host as string, halves.guest as string]
  const seed = dealSeed(id, hostHalf, guestHalf)
  const { deckSize, tieRule, prizeOrder } = state.rules
  // An open hand shows the whole order, so it is dealt at once. A hidden one gets its first prize only.
  const match = prizeOrder === 'open'
    ? startMatch(seed, deckSize, tieRule, prizeOrder)
    : startDrawnMatch(seed, drawPrize(id, 0, hostHalf, guestHalf, deckRanks(deckSize)), deckSize, tieRule)
  return { ...state, status: 'playing', seedHalves: halves, seed, match }
}

function applyReveal(state: SessionState, from: Seat, round: number, bid: number, nonce: string): SessionState {
  if (state.status !== 'playing' || !state.match) fail('out-of-turn', from, 'A reveal outside a match.')
  const match = state.match
  if (round !== match.round) fail('wrong-round', from, `A reveal for round ${round} in round ${match.round}.`)
  if (state.reveals[from] !== null) fail('repeated', from, `A second reveal in round ${round}.`)
  const commit = state.commits[from]
  if (!commit || !state.commits[otherSeat(from)]) fail('early-reveal', from, `A reveal in round ${round} before both bids were sealed.`)
  if (bidCommitHash(currentMatchId(state), round, from, bid, nonce) !== commit) fail('bad-reveal', from, `The round ${round} reveal does not match its commit.`)
  if (!handOf(match, from).includes(bid as Rank)) fail('illegal-card', from, `The ${from} revealed ${bid}, a card it does not hold.`)

  const reveals = withSeat(state.reveals, from, bid as Rank)
  const nonces = withSeat(state.nonces, from, nonce)
  if (reveals.host === null || reveals.guest === null) return { ...state, reveals, nonces }

  const pair: BidPair = { host: reveals.host, guest: reveals.guest }
  const drawn = match.drawn && match.remainingPrizes.length > 0
    ? drawPrize(currentMatchId(state), round, nonces.host as string, nonces.guest as string, match.remainingPrizes)
    : undefined
  const next = applyBidPair(match, pair.host, pair.guest, drawn)
  const played: SessionState = { ...state, match: next, bids: [...state.bids, pair], commits: NOBODY, reveals: NOBODY, nonces: NOBODY }
  if (next.phase !== 'complete') return played
  const winner = next.winner === 'draw' ? 'draw' : next.winner === 'human' ? 'host' : 'guest'
  return finish(played, { winner, by: 'score' })
}

function finish(state: SessionState, outcome: Outcome): SessionState {
  const match = state.match as MatchState
  const result: GameResult = {
    game: state.game,
    seed: state.seed as number,
    rules: state.rules,
    prizes: match.revealedPrizes,
    bids: state.bids,
    hostScore: match.humanScore,
    guestScore: match.botScore,
    outcome,
  }
  return { ...state, status: 'finished', outcome, results: [...state.results, result] }
}

// ---------------------------------------------------------------------------
// One seat's view

/** What one player keeps to itself: its seed half and its sealed bid. An online room's are saved across reloads (plan P7.5). */
export interface Secrets {
  readonly seed: { readonly game: number; readonly half: string } | null
  readonly bid: { readonly game: number; readonly round: number; readonly bid: Rank; readonly nonce: string } | null
}

export const NO_SECRETS: Secrets = { seed: null, bid: null }

/**
 * The player's phase:
 * - `lobby`: setting up (names, rules, the seed exchange);
 * - `bidding`: this player hasn't sealed a bid this round;
 * - `waiting`: sealed, waiting for the rival's bid;
 * - `revealing`: both sealed, the reveals are on their way;
 * - `finished` and `fault`.
 */
export type LocalPhase = 'lobby' | 'bidding' | 'waiting' | 'revealing' | 'finished' | 'fault'

export type LocalResult = 'win' | 'loss' | 'draw'

export interface LocalView {
  readonly phase: LocalPhase
  readonly seat: Seat
  readonly me: PlayerInfo | null
  readonly rival: PlayerInfo | null
  readonly rules: MatchRules
  /** Who has agreed to start under these rules. */
  readonly ready: { readonly me: boolean; readonly rival: boolean }
  readonly game: number
  /** The match with this player in the engine's `human` seat and the friend in the `bot` seat. */
  readonly match: MatchState | null
  /** This player's sealed bid this round, if any. */
  readonly myBid: Rank | null
  readonly rivalSealed: boolean
  readonly outcome: { readonly result: LocalResult; readonly by: Outcome['by'] } | null
  readonly rematch: { readonly me: boolean; readonly rival: boolean }
  readonly fault: Fault | null
  /** This player sealed a bid (or the seed) but the secret behind it is gone, so it can't reveal. */
  readonly lostSecret: boolean
}

/** Rebuilds a match with `seat` in the engine's `human` seat. */
export function matchFor(state: SessionState, seat: Seat): MatchState | null {
  if (!state.match) return null
  if (seat === 'host') return state.match
  let match = dealOf(state.match)
  for (const pair of state.bids) match = applyBidPair(match, pair.guest, pair.host, state.match.revealedPrizes[match.round])
  return match
}

/** The secret bid that opens this seat's commit in the current round, if the player still has it. */
export function sealedBid(state: SessionState, seat: Seat, secrets: Secrets): Secrets['bid'] {
  const commit = state.commits[seat]
  const secret = secrets.bid
  if (!commit || !secret || !state.match) return null
  if (secret.game !== state.game || secret.round !== state.match.round) return null
  return bidCommitHash(matchId(state.room, state.game), secret.round, seat, secret.bid, secret.nonce) === commit ? secret : null
}

export function viewSession(state: SessionState, seat: Seat, secrets: Secrets = NO_SECRETS): LocalView {
  const rival = otherSeat(seat)
  const sealed = sealedBid(state, seat, secrets)
  const lostBid = state.status === 'playing' && state.commits[seat] !== null && state.reveals[seat] === null && !sealed
  const lostSeed =
    state.status === 'lobby' &&
    state.committer === seat &&
    state.seedCommit !== null &&
    !(secrets.seed?.game === state.game && seedCommitHash(matchId(state.room, state.game), secrets.seed.half) === state.seedCommit)

  let phase: LocalPhase
  if (state.status === 'playing') {
    phase = !state.commits[seat] ? 'bidding' : !state.commits[rival] ? 'waiting' : 'revealing'
  } else {
    phase = state.status
  }

  const outcome = state.outcome && {
    result: state.outcome.winner === 'draw' ? ('draw' as const) : state.outcome.winner === seat ? ('win' as const) : ('loss' as const),
    by: state.outcome.by,
  }
  return {
    phase,
    seat,
    me: state.players[seat],
    rival: state.players[rival],
    rules: state.rules,
    ready: { me: state.ready[seat], rival: state.ready[rival] },
    game: state.game,
    match: matchFor(state, seat),
    myBid: state.reveals[seat] ?? sealed?.bid ?? null,
    rivalSealed: state.commits[rival] !== null,
    outcome,
    rematch: { me: state.rematch[seat], rival: state.rematch[rival] },
    fault: state.fault,
    lostSecret: lostBid || lostSeed,
  }
}
