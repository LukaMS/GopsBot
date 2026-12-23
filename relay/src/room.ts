import { DurableObject } from 'cloudflare:workers'
import { CLOSE, PING, PONG, SUBPROTOCOL, type ClientFrame, type Open, type Seat, type ServerFrame } from './frames'

export interface Env {
  readonly ROOMS: DurableObjectNamespace<Room>
  readonly ALLOWED_ORIGINS: string
}

/** The largest frame a browser may send, in bytes. The game's messages are under 300. */
export const MESSAGE_BYTES = 2048
/**
 * About 33 matches of 13 cards, or 57 of 7. Browsers replay the whole log when they come back, and
 * a room should hold fewer matches than the 100 a player's record keeps.
 */
export const MESSAGES_PER_ROOM = 2000
/** A room nobody has joined, left or written in for this long is deleted. */
export const IDLE_MS = 24 * 60 * 60_000
/** While someone is connected, how often to look for connections that died without closing. */
export const SWEEP_MS = 60_000
/** Browsers slow a hidden tab's timers to one a minute, so a living client may be quiet for that long. */
export const SILENT_MS = 150_000

const SEATS: readonly Seat[] = ['host', 'guest']

/** Kept with each socket through hibernation. `gone`: we closed it or saw it close, and it no longer counts. */
interface Attachment {
  readonly seat: Seat
  readonly connectedAt: number
  readonly gone?: boolean
}

type LogRow = { seq: number; seat: Seat; id: string; body: string; away: number }

/**
 * One room (plan P7.3): two seats and an ordered log that both receive. It knows nothing about the
 * game. Everything is in SQLite or on the sockets, because the object hibernates between messages
 * and loses its memory. An unused room has no tables at all, so a mistyped code stores nothing.
 */
export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG))
  }

  /** `index.ts` has checked the request. Nothing here waits before the backlog is sent, so no live entry can slip in ahead of it. */
  async fetch(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams
    const token = (request.headers.get('Sec-WebSocket-Protocol') ?? '').split(',')[1].trim()
    const now = Date.now()
    const { 0: client, 1: socket } = new WebSocketPair()
    const response = new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': SUBPROTOCOL } })

    const claim = this.claim(token, params.get('open') as Open | null, now)
    if ('refused' in claim) {
      // A browser can't read a refused handshake's status, so accept it and say why in the close code.
      socket.accept()
      socket.close(CLOSE[claim.refused], claim.refused)
      return response
    }

    const { seat } = claim
    for (const old of this.live(seat)) this.drop(old, 'replaced')
    this.ctx.acceptWebSocket(socket)
    socket.serializeAttachment({ seat, connectedAt: now } satisfies Attachment)
    const rivals = this.live().filter((other) => seatOf(other) !== seat)
    send(socket, { kind: 'welcome', seat, rivalOnline: rivals.length > 0, limit: MESSAGES_PER_ROOM })
    for (const row of this.sql<LogRow>('SELECT seq, seat, id, body, away FROM log WHERE seq > ? ORDER BY seq', Number(params.get('since') ?? 0))) send(socket, entryFrame(row))
    send(socket, { kind: 'synced' })
    for (const rival of rivals) send(rival, { kind: 'presence', seat, online: true })
    await this.ctx.storage.setAlarm(now + SWEEP_MS)
    return response
  }

  webSocketMessage(socket: WebSocket, data: string | ArrayBuffer): void {
    if (isGone(socket)) return
    if (typeof data !== 'string') return this.leave(socket, 'malformed')
    if (new TextEncoder().encode(data).length > MESSAGE_BYTES) return this.leave(socket, 'tooBig')
    const frame = parseFrame(data)
    if (!frame) return this.leave(socket, 'malformed')

    const seat = seatOf(socket)
    const [known] = this.sql<LogRow>('SELECT seq, seat, id, body, away FROM log WHERE seat = ? AND id = ?', seat, frame.id)
    if (known) return send(socket, entryFrame(known))
    const [{ last }] = this.sql<{ last: number }>('SELECT COALESCE(MAX(seq), 0) AS last FROM log')
    if (last >= MESSAGES_PER_ROOM) {
      for (const each of this.live()) this.drop(each, 'spent')
      return
    }
    const now = Date.now()
    const row: LogRow = { seq: last + 1, seat, id: frame.id, body: JSON.stringify(frame.body), away: this.away(socket, now) }
    this.sql('INSERT INTO log (seq, seat, id, body, away, at) VALUES (?, ?, ?, ?, ?, ?)', row.seq, row.seat, row.id, row.body, row.away, now)
    for (const each of this.live()) send(each, entryFrame(row))
  }

  webSocketClose(socket: WebSocket): void {
    this.leave(socket)
    // Nothing answers the browser's close for a hibernating socket, and until then the browser waits.
    try {
      socket.close(1000)
    } catch {
      // It is closed on both sides already.
    }
  }

  webSocketError(socket: WebSocket): void {
    this.leave(socket)
  }

  /** Runs every minute while someone is connected, and then once the room has been idle for a day. */
  async alarm(): Promise<void> {
    if (!this.exists()) return
    const now = Date.now()
    const [{ active }] = this.sql<{ active: number }>('SELECT MAX(at) AS active FROM (SELECT seen AS at FROM seats UNION ALL SELECT at FROM log)')
    if (now - active >= IDLE_MS) {
      for (const socket of this.live()) this.drop(socket, 'expired')
      await this.ctx.storage.deleteAlarm()
      await this.ctx.storage.deleteAll()
      return
    }
    for (const socket of this.live()) {
      const pinged = this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0
      if (now - Math.max(pinged, attachment(socket).connectedAt) >= SILENT_MS) this.leave(socket, 'silent')
    }
    const deleteAt = active + IDLE_MS
    await this.ctx.storage.setAlarm(this.live().length > 0 ? Math.min(now + SWEEP_MS, deleteAt) : deleteAt)
  }

  /** The seat this token holds or can have, creating the room if it may. */
  private claim(token: string, open: Open | null, now: number): { seat: Seat } | { refused: keyof typeof CLOSE } {
    if (!this.exists()) {
      if (open === 'join') return { refused: 'noRoom' }
      this.sql('CREATE TABLE seats (seat TEXT PRIMARY KEY, token TEXT NOT NULL, seen INTEGER NOT NULL)')
      this.sql('CREATE TABLE log (seq INTEGER PRIMARY KEY, seat TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, away INTEGER NOT NULL, at INTEGER NOT NULL, UNIQUE (seat, id))')
    }
    const seats = this.sql<{ seat: Seat; token: string }>('SELECT seat, token FROM seats')
    const mine = seats.find((held) => held.token === token)
    if (mine) {
      this.seen(mine.seat, now)
      return { seat: mine.seat }
    }
    if (open === 'create' && seats.length > 0) return { refused: 'taken' }
    const seat = SEATS.find((each) => !seats.some((held) => held.seat === each))
    if (!seat) return { refused: 'full' }
    this.sql('INSERT INTO seats (seat, token, seen) VALUES (?, ?, ?)', seat, token, now)
    return { seat }
  }

  /** How long the seat across from this connection has been gone: see `Entry.away`. */
  private away(socket: WebSocket, now: number): number {
    const { seat, connectedAt } = attachment(socket)
    const rival = seat === 'host' ? 'guest' : 'host'
    if (this.live(rival).length > 0) return 0
    // `seen` is when the seat's last connection ended, now that it has none.
    const [left] = this.sql<{ seen: number }>('SELECT seen FROM seats WHERE seat = ?', rival)
    return left ? Math.max(0, now - Math.max(left.seen, connectedAt)) : 0
  }

  /** Stops counting a connection that has closed, or closes it for `reason`, and tells the other seat. */
  private leave(socket: WebSocket, reason?: keyof typeof CLOSE): void {
    if (isGone(socket)) return
    const seat = seatOf(socket)
    this.drop(socket, reason)
    if (this.exists()) this.seen(seat, Date.now())
    for (const other of this.live()) if (seatOf(other) !== seat) send(other, { kind: 'presence', seat, online: false })
  }

  private drop(socket: WebSocket, reason?: keyof typeof CLOSE): void {
    socket.serializeAttachment({ ...attachment(socket), gone: true } satisfies Attachment)
    if (reason) socket.close(CLOSE[reason], reason)
  }

  private seen(seat: Seat, now: number): void {
    this.sql('UPDATE seats SET seen = ? WHERE seat = ?', now, seat)
  }

  private live(seat?: Seat): WebSocket[] {
    return this.ctx.getWebSockets().filter((socket) => !isGone(socket) && (seat === undefined || seatOf(socket) === seat))
  }

  private exists(): boolean {
    return this.sql('SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?', 'table', 'seats').length > 0
  }

  private sql<T extends Record<string, SqlStorageValue>>(query: string, ...values: SqlStorageValue[]): T[] {
    return this.ctx.storage.sql.exec<T>(query, ...values).toArray()
  }
}

const attachment = (socket: WebSocket) => socket.deserializeAttachment() as Attachment
const seatOf = (socket: WebSocket) => attachment(socket).seat
const isGone = (socket: WebSocket) => attachment(socket).gone === true

const entryFrame = ({ seq, seat, id, body, away }: LogRow): ServerFrame => ({ kind: 'entry', id, entry: { seq, from: seat, body: JSON.parse(body) as unknown, away } })

function send(socket: WebSocket, frame: ServerFrame): void {
  try {
    socket.send(JSON.stringify(frame))
  } catch {
    // It has just closed; `webSocketClose` follows, and the client catches up when it reconnects.
  }
}

function parseFrame(data: string): ClientFrame | null {
  try {
    const frame = JSON.parse(data) as Partial<ClientFrame> | null
    const { kind, id, body } = frame ?? {}
    return kind === 'send' && typeof id === 'string' && id.length >= 1 && id.length <= 64 && body !== undefined ? { kind, id, body } : null
  } catch {
    return null
  }
}
