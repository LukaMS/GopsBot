import type { Rank } from '../game/engine'
import { discardedPoints, matchOutlook } from '../game/table'
import {
  MATCH_ENTRIES,
  PROTOCOL_VERSION,
  bidCommitHash,
  cryptoRandom,
  matchId,
  newSecret,
  otherSeat,
  parseMessage,
  seedCommitHash,
  type LogEntry,
  type MatchRules,
  type Message,
  type RandomBytes,
  type Seat,
} from './protocol'
import { NO_SECRETS, handOf, initialSession, isAgreed, sealedBid, step, viewSession, type LocalView, type Secrets, type SessionState } from './session'
import type { RoomTransport } from './transport'

export interface FriendSessionOptions {
  readonly room: string
  readonly seat: Seat
  readonly name: string
  readonly transport: RoomTransport
  /** Secrets saved before a reload (plan 7.5). */
  readonly secrets?: Secrets
  readonly random?: RandomBytes
}

/**
 * One player's side of a friend match (plan 7.1). It reduces the room's log with `step`, and does
 * the protocol's chores itself: the hello, the seed exchange once both players are ready, and the
 * reveal once both bids are sealed. The player's own moves are `ready`, `bid`, `finish`, `resign`,
 * `claim` and `rematch`. It acts only after the transport's backlog has arrived, so a reconnect never resends.
 *
 * Listeners run whenever the view or the secrets change, and before a message that depends on a
 * new secret is sent, so a listener that saves the secrets can't lose a sealed bid.
 */
export class FriendSession {
  readonly room: string
  readonly seat: Seat
  readonly log: LogEntry[] = []
  private state: SessionState
  private secretsNow: Secrets
  private readonly transport: RoomTransport
  private readonly random: RandomBytes
  private readonly name: string
  private readonly sent = new Set<string>()
  private readonly listeners = new Set<(view: LocalView) => void>()
  /** The player's wish to start: for which match and, for a guest, under which rules. */
  private readyFor: { readonly game: number; readonly rulesSeq: number | null } | null = null
  /** How many changes of the rules this host has sent that aren't in the log yet, and the last of them. */
  private rulesOnTheWay = 0
  private lastRules: MatchRules | null = null
  private rematchFor: number | null = null
  private finishingGame: number | null = null
  private synced = false
  private closed = false
  private readonly unsubscribe: () => void

  constructor(options: FriendSessionOptions) {
    this.room = options.room
    this.seat = options.seat
    this.name = options.name
    this.transport = options.transport
    this.random = options.random ?? cryptoRandom
    this.secretsNow = options.secrets ?? NO_SECRETS
    this.state = initialSession(options.room)
    this.unsubscribe = this.transport.onMessage((entry) => this.receive(entry))
    void this.transport.ready.then(() => {
      this.synced = true
      this.act()
      this.emit()
    })
  }

  get view(): LocalView {
    return viewSession(this.state, this.seat, this.secretsNow)
  }

  /** The shared state, the same in both browsers for the same log. */
  get shared(): SessionState {
    return this.state
  }

  get secrets(): Secrets {
    return this.secretsNow
  }

  /** The card this player has chosen for the current round. It is final, even before its commit is in the log. */
  get lockedBid(): Rank | null {
    const { bid } = this.secretsNow
    const { status, game, match } = this.state
    if (!bid || !match || status !== 'playing' || bid.game !== game || bid.round !== match.round) return null
    // A saved bid is only as good as the browser's storage, and a card that isn't held would end the match.
    return handOf(match, this.seat).includes(bid.bid) ? bid.bid : null
  }

  /** Whether this player's remaining cards play themselves in this match (see `finish`); it stays on once the match is over. */
  get finishing(): boolean {
    return this.finishingGame === this.state.game
  }

  /** Whether the room's log has space for one more match. Once either player has asked for it, it does. */
  get hasRoom(): boolean {
    const { limit } = this.transport
    const { seq, rematch } = this.state
    return limit === undefined || rematch.host || rematch.guest || seq + MATCH_ENTRIES <= limit
  }

  subscribe(listener: (view: LocalView) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Whether the room's rules were ever chosen; if not, they are still the standard ones. */
  get rulesChosen(): boolean {
    return this.state.rulesSeq > 0
  }

  /** The rules as this player should see them: a host's own change counts at once. */
  get rules(): MatchRules {
    return this.rulesOnTheWay > 0 && this.lastRules ? this.lastRules : this.state.rules
  }

  /** The host's rules for the next match; only in the lobby until both are ready. Both must then press ready again. */
  setRules(rules: MatchRules): void {
    if (this.seat !== 'host') throw new Error('Only the host sets the rules.')
    if (this.state.status !== 'lobby' || isAgreed(this.state)) throw new Error('The rules are fixed once both players are ready.')
    this.readyFor = null
    this.rulesOnTheWay += 1
    this.lastRules = rules
    this.send({ type: 'rules', ...rules })
    this.emit()
  }

  /** The player agrees to start the next match under the rules as they are now; the seed exchange runs once both have. */
  ready(): void {
    this.readyFor = { game: this.state.game, rulesSeq: this.seat === 'host' ? null : this.state.rulesSeq }
    this.act()
  }

  /** Seals a bid for the current round. It is revealed once the rival's bid is sealed too. */
  bid(rank: Rank): void {
    const view = this.view
    const match = view.match
    if (view.phase !== 'bidding' || !match) throw new Error('No bid is wanted now.')
    if (!match.remainingHumanBids.includes(rank)) throw new Error(`You don't hold a ${rank}.`)
    if (this.lockedBid !== null) throw new Error('This round\u2019s bid is already sealed.')
    this.secretsNow = { ...this.secretsNow, bid: { game: this.state.game, round: match.round, bid: rank, nonce: newSecret(this.random) } }
    this.emit()
    this.act()
  }

  /**
   * Once the result is decided: bids this player's lowest card in this round and every later one.
   * The friend's side doesn't change; they may do the same or keep choosing.
   */
  finish(): void {
    const match = this.view.match
    if (this.state.status !== 'playing' || !match) throw new Error('There is no match to finish.')
    if (matchOutlook(match.humanScore, match.botScore, match.deckSize, discardedPoints(match.history)) === 'open') throw new Error('The result is still open.')
    this.finishingGame = this.state.game
    this.act()
    this.emit()
  }

  resign(): void {
    if (this.state.status !== 'playing') throw new Error('There is no match to resign.')
    this.sendOnce(`resign:${this.state.game}`, () => ({ type: 'resign' }))
  }

  /** Takes the win from a player who has gone. It comes to nothing if they sent anything the log hasn't shown yet. */
  claim(): void {
    if (this.state.status !== 'playing') throw new Error('There is no match to claim.')
    const after = this.state.seq
    this.sendOnce(`claim:${after}`, () => ({ type: 'claim', after }))
  }

  rematch(): void {
    if (this.state.status !== 'finished') throw new Error('The match is still going.')
    this.rematchFor = this.state.game
    this.act()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.unsubscribe()
    this.transport.close()
    this.listeners.clear()
  }

  private receive(entry: LogEntry): void {
    if (this.closed || entry.seq <= this.state.seq) return
    this.log.push(entry)
    this.state = step(this.state, entry)
    if (this.rulesOnTheWay > 0 && entry.from === this.seat && parseMessage(entry.body)?.type === 'rules') this.rulesOnTheWay -= 1
    this.act()
    this.emit()
  }

  private emit(): void {
    if (this.closed) return
    const view = this.view
    for (const listener of [...this.listeners]) listener(view)
  }

  private send(message: Message): void {
    if (!this.closed) this.transport.send(message)
  }

  private sendOnce(key: string, build: () => Message): void {
    if (this.sent.has(key)) return
    this.sent.add(key)
    this.send(build())
  }

  /** Sends whatever the protocol now asks of this seat. */
  private act(): void {
    const state = this.state
    if (!this.synced || this.closed || state.status === 'fault') return
    const me = this.seat
    const rival = otherSeat(me)
    const game = state.game

    if (!state.players[me]) this.sendOnce('hello', () => ({ type: 'hello', version: PROTOCOL_VERSION, name: this.name }))

    if (state.status === 'lobby' && state.players.host && state.players.guest) {
      const id = matchId(this.room, game)
      const wish = this.readyFor
      // The host's own change of rules must be in the log first, or this would agree to the old ones.
      if (wish?.game === game && !state.ready[me] && (wish.rulesSeq === null ? this.rulesOnTheWay === 0 : wish.rulesSeq === state.rulesSeq)) {
        this.sendOnce(`ready:${game}:${state.rulesSeq}`, () => ({ type: 'ready', rules: state.rulesSeq }))
      }
      const agreed = isAgreed(state)
      if (agreed && state.committer === me && !state.seedCommit && !this.sent.has(`seed-commit:${game}`)) {
        const half = newSecret(this.random)
        this.secretsNow = { ...this.secretsNow, seed: { game, half } }
        this.emit()
        this.sendOnce(`seed-commit:${game}`, () => ({ type: 'seed-commit', hash: seedCommitHash(id, half) }))
      }
      if (agreed && state.committer !== me && state.seedCommit && !state.seedHalves[me]) {
        this.sendOnce(`seed:${game}`, () => ({ type: 'seed', half: newSecret(this.random) }))
      }
      const own = this.secretsNow.seed
      if (state.committer === me && state.seedCommit && state.seedHalves[rival] && !state.seedHalves[me] && own?.game === game) {
        if (seedCommitHash(id, own.half) === state.seedCommit) this.sendOnce(`seed:${game}`, () => ({ type: 'seed', half: own.half }))
      }
    }

    // Also a bid saved before a reload whose commit never reached the log.
    const chosen = this.secretsNow.bid
    if (chosen && this.lockedBid !== null && !state.commits[me]) {
      this.sendOnce(`commit:${game}:${chosen.round}`, () => ({
        type: 'commit',
        round: chosen.round,
        hash: bidCommitHash(matchId(this.room, game), chosen.round, me, chosen.bid, chosen.nonce),
      }))
    }

    if (state.status === 'playing' && state.match && state.commits[rival] && state.reveals[me] === null) {
      const sealed = sealedBid(state, me, this.secretsNow)
      if (sealed) {
        this.sendOnce(`reveal:${game}:${sealed.round}`, () => ({ type: 'reveal', round: sealed.round, bid: sealed.bid, nonce: sealed.nonce }))
      }
    }

    if (state.status === 'playing' && this.finishing && this.lockedBid === null && !state.commits[me]) {
      this.bid(Math.min(...(this.view.match?.remainingHumanBids ?? [])) as Rank)
    }

    if (state.status === 'finished' && this.rematchFor === game && !state.rematch[me]) {
      this.sendOnce(`rematch:${game}`, () => ({ type: 'rematch' }))
    }
  }
}
