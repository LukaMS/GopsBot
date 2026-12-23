import { isSeat, otherSeat, type LogEntry, type Seat } from './protocol'

/**
 * A room's transport (plan 7.1): one ordered, replayable log per room, shared by its two seats.
 *
 * Whoever keeps the log (the relay in 7.3, the host's tab for `BroadcastChannel`, the test's
 * `MemoryRoom`) numbers each message from 1 with no gaps, stamps it with the seat that sent it and
 * how long the other seat had been gone, and delivers it to both seats, the sender included. A seat connecting with `since = N` first gets
 * every entry after N, then the live ones; `ready` settles once that backlog has arrived.
 */
export interface RoomTransport {
  readonly seat: Seat
  /** Resolves once the entries logged before this connection have been delivered. */
  readonly ready: Promise<void>
  /** Sends a message (any JSON value) to the log. */
  send(body: unknown): void
  /** Each entry once, in order. Returns an unsubscribe function. */
  onMessage(handler: (entry: LogEntry) => void): () => void
  /** Whether the other seat is connected: how it is now, if that is known, and then each change. Not logged. */
  onPresence(handler: (presence: Presence) => void): () => void
  /** Each time this seat's own connection is lost or back. Only the relay's rooms can lose it. */
  onConnection?(handler: (connected: boolean) => void): () => void
  /** How many entries the room's log can hold. Only the relay's rooms have a limit. */
  readonly limit?: number
  /** Settles if the room ends for this seat by anything but `close`. Only the relay's rooms do. */
  readonly ended?: Promise<RoomEnd>
  close(): void
}

/** Why an online room refused or ended a seat (plan P7.3). `endedProblem` puts each into words. */
export type RoomEnd = 'full' | 'noRoom' | 'taken' | 'replaced' | 'expired' | 'spent' | 'broken'

export interface Presence {
  readonly seat: Seat
  readonly online: boolean
}

export type ConnectRoom = (room: string, seat: Seat, since?: number) => RoomTransport

/** Delivers each entry exactly once and in order, holding any that arrive ahead of a gap. */
export class OrderedInbox {
  private last: number
  private readonly early = new Map<number, LogEntry>()
  private readonly handlers = new Set<(entry: LogEntry) => void>()

  constructor(since: number) {
    this.last = since
  }

  get seq(): number {
    return this.last
  }

  subscribe(handler: (entry: LogEntry) => void): () => void {
    this.handlers.add(handler)
    return () => this.handlers.delete(handler)
  }

  push(entry: LogEntry): void {
    if (entry.seq <= this.last) return
    this.early.set(entry.seq, entry)
    for (let next = this.early.get(this.last + 1); next; next = this.early.get(this.last + 1)) {
      this.early.delete(next.seq)
      this.last = next.seq
      for (const handler of [...this.handlers]) handler(next)
    }
  }
}

export class Listeners<T> {
  private readonly handlers = new Set<(value: T) => void>()

  add(handler: (value: T) => void): () => void {
    this.handlers.add(handler)
    return () => this.handlers.delete(handler)
  }

  emit(value: T): void {
    for (const handler of [...this.handlers]) handler(value)
  }
}

/** The next macrotask: `setImmediate` where there is one (Node, in tests), as `setTimeout` waits for a timer tick on Windows. */
export function nextTask(): Promise<void> {
  return new Promise((resolve) => (typeof setImmediate === 'function' ? setImmediate(resolve) : setTimeout(resolve, 0)))
}

/** A JSON round trip, so tests catch anything a real network couldn't carry. */
function overTheWire(body: unknown): unknown {
  return JSON.parse(JSON.stringify(body) ?? 'null')
}

/** When each seat was left, for the `away` of a log's entries. The relay keeps its own. */
class Absences {
  private readonly since = new Map<Seat, number>()

  set(seat: Seat, online: boolean): void {
    if (online) this.since.delete(seat)
    else if (!this.since.has(seat)) this.since.set(seat, Date.now())
  }

  /** How long the seat across from `from` has been gone. */
  facing(from: Seat): number {
    const since = this.since.get(otherSeat(from))
    return since === undefined ? 0 : Math.max(0, Date.now() - since)
  }
}

/**
 * An in-memory room for tests. Delivery is asynchronous (a microtask per entry), like a network.
 * `post` appends a message as a seat without a client, so tests can play a cheating rival.
 */
export class MemoryRoom {
  readonly log: LogEntry[] = []
  private readonly members = new Set<MemoryTransport>()
  private readonly absences = new Absences()

  /** `limit` is only what the room says of itself: it takes more all the same. */
  constructor(readonly limit?: number) {}

  connect(seat: Seat, since = 0): RoomTransport {
    const transport = new MemoryTransport(this, seat, since)
    this.members.add(transport)
    this.absences.set(seat, true)
    for (const member of this.members) {
      if (member !== transport && member.seat !== seat) {
        member.presence.emit({ seat, online: true })
        transport.presence.emit({ seat: member.seat, online: true })
      }
    }
    return transport
  }

  post(from: Seat, body: unknown, away = this.absences.facing(from)): LogEntry {
    const entry: LogEntry = { seq: this.log.length + 1, from, body: overTheWire(body), away }
    this.log.push(entry)
    for (const member of this.members) queueMicrotask(() => member.receive(entry))
    return entry
  }

  isOnline(seat: Seat): boolean {
    return [...this.members].some((member) => member.seat === seat)
  }

  leave(transport: MemoryTransport): void {
    if (!this.members.delete(transport)) return
    if (!this.isOnline(transport.seat)) this.absences.set(transport.seat, false)
    for (const member of this.members) {
      if (member.seat !== transport.seat) member.presence.emit({ seat: transport.seat, online: false })
    }
  }

  /** Resolves once every delivery and every reaction to one has run (deliveries are microtasks). */
  async settle(): Promise<void> {
    for (let pass = 0; pass < 3; pass += 1) await nextTask()
  }
}

class MemoryTransport implements RoomTransport {
  readonly ready: Promise<void>
  readonly presence = new Listeners<Presence>()
  private readonly inbox: OrderedInbox
  private closed = false
  /** Entries that came before anyone listened, as the relay's client keeps them. */
  private held: LogEntry[] | null = []

  constructor(
    private readonly room: MemoryRoom,
    readonly seat: Seat,
    since: number,
  ) {
    this.inbox = new OrderedInbox(since)
    const backlog = room.log.slice(since)
    this.ready = new Promise((resolve) =>
      queueMicrotask(() => {
        for (const entry of backlog) this.receive(entry)
        resolve()
      }),
    )
  }

  get limit(): number | undefined {
    return this.room.limit
  }

  receive(entry: LogEntry): void {
    if (this.closed) return
    if (this.held) this.held.push(entry)
    else this.inbox.push(entry)
  }

  send(body: unknown): void {
    if (this.closed) throw new Error('This connection is closed.')
    this.room.post(this.seat, body)
  }

  onMessage(handler: (entry: LogEntry) => void): () => void {
    const unsubscribe = this.inbox.subscribe(handler)
    const waiting = this.held ?? []
    this.held = null
    for (const entry of waiting) this.inbox.push(entry)
    return unsubscribe
  }

  onPresence(handler: (presence: Presence) => void): () => void {
    const seat = otherSeat(this.seat)
    handler({ seat, online: this.room.isOnline(seat) })
    return this.presence.add(handler)
  }

  close(): void {
    this.closed = true
    this.room.leave(this)
  }
}

// ---------------------------------------------------------------------------
// Two tabs of one browser

/** What travels on the channel. The host's tab keeps the log; the guest's sends it submissions. */
type ChannelMessage =
  | { readonly kind: 'submit'; readonly id: string; readonly body: unknown }
  | { readonly kind: 'entry'; readonly entry: LogEntry; readonly id?: string }
  | { readonly kind: 'sync'; readonly since: number }
  | { readonly kind: 'synced'; readonly upTo: number }
  | { readonly kind: 'presence'; readonly seat: Seat; readonly online: boolean; readonly reply?: boolean }

interface ChannelLike {
  postMessage(message: unknown): void
  onmessage: ((event: MessageEvent) => void) | null
  close(): void
}

export type ChannelFactory = (name: string) => ChannelLike

const defaultChannel: ChannelFactory = (name) => new BroadcastChannel(name)

let submissions = 0

/**
 * A room shared by two tabs of one browser over `BroadcastChannel` (`?friend=local`, plan 7.2).
 * The host's tab keeps the log in memory and numbers the guest's messages; the guest resends any
 * message the host hasn't logged when the host's tab (re)appears. The log lives as long as the
 * host's tab: this transport is for local play and tests, and the relay (7.3) replaces it online.
 */
export function connectBroadcast(room: string, seat: Seat, since = 0, channelFactory: ChannelFactory = defaultChannel): RoomTransport {
  const channel = channelFactory(`gops-friend:${room}`)
  const inbox = new OrderedInbox(since)
  const presence = new Listeners<Presence>()
  const log: LogEntry[] = []
  const absences = new Absences()
  const logged = new Set<string>()
  const outbox = new Map<string, unknown>()
  let closed = false
  let markReady: () => void = () => {}
  const ready = new Promise<void>((resolve) => {
    markReady = resolve
  })

  const post = (message: ChannelMessage) => {
    if (!closed) channel.postMessage(message)
  }

  const append = (from: Seat, body: unknown, id?: string) => {
    if (id !== undefined) {
      if (logged.has(id)) return
      logged.add(id)
    }
    const entry: LogEntry = { seq: log.length + 1, from, body: overTheWire(body), away: absences.facing(from) }
    log.push(entry)
    post({ kind: 'entry', entry, id })
    queueMicrotask(() => {
      if (!closed) inbox.push(entry)
    })
  }

  const resend = () => {
    for (const [id, body] of outbox) post({ kind: 'submit', id, body })
  }

  channel.onmessage = (event: MessageEvent) => {
    const message = event.data as ChannelMessage
    if (closed || typeof message !== 'object' || message === null) return
    switch (message.kind) {
      case 'submit':
        if (seat === 'host') append('guest', message.body, message.id)
        return
      case 'sync':
        if (seat !== 'host') return
        for (const entry of log.slice(Math.max(0, message.since))) post({ kind: 'entry', entry })
        post({ kind: 'synced', upTo: log.length })
        return
      case 'entry':
        if (seat === 'host') return
        if (message.id !== undefined) outbox.delete(message.id)
        inbox.push(message.entry)
        return
      case 'synced':
        if (seat === 'host') return
        // Entries before `upTo` were posted ahead of this message, and the channel keeps order.
        if (inbox.seq >= message.upTo) markReady()
        return
      case 'presence':
        if (!isSeat(message.seat) || message.seat === seat) return
        absences.set(message.seat, message.online)
        presence.emit({ seat: message.seat, online: message.online })
        if (message.online && !message.reply) post({ kind: 'presence', seat, online: true, reply: true })
        if (message.online && message.seat === 'host') {
          resend()
          post({ kind: 'sync', since: inbox.seq })
        }
        return
    }
  }

  if (seat === 'host') {
    // A fresh host tab starts an empty log, so there's no backlog to wait for.
    queueMicrotask(markReady)
  }
  post({ kind: 'presence', seat, online: true })
  if (seat === 'guest') post({ kind: 'sync', since })

  return {
    seat,
    ready,
    send(body: unknown) {
      if (closed) throw new Error('This connection is closed.')
      if (seat === 'host') {
        append('host', body)
        return
      }
      submissions += 1
      const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${submissions}`
      outbox.set(id, overTheWire(body))
      post({ kind: 'submit', id, body: outbox.get(id) })
    },
    onMessage: (handler) => inbox.subscribe(handler),
    onPresence: (handler) => presence.add(handler),
    close() {
      if (closed) return
      post({ kind: 'presence', seat, online: false })
      closed = true
      channel.close()
    },
  }
}
