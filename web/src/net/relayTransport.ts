import type { ClientFrame, Open, ServerFrame } from '../../../relay/src/frames'
import { newSecret, otherSeat, type LogEntry, type Seat } from './protocol'
import { Listeners, OrderedInbox, type Presence, type RoomEnd, type RoomTransport } from './transport'

export type { Open }

/**
 * An online room (plan P7.3): the transport that talks to the relay in `relay/`. It reconnects by
 * itself, asks only for the entries it missed, and resends whatever the relay hasn't logged. The
 * relay logs a message once however often it is sent, so a dropped connection loses and doubles nothing.
 */

// The same values as in relay/src/frames.ts; relayTransport.test.ts compares them.
export const SUBPROTOCOL = 'gops-relay.v1'
export const PING = 'ping'
export const PONG = 'pong'

/** The close codes after which reconnecting is pointless. Any other close is a lost connection. */
export const FINAL_CLOSE: Readonly<Record<number, RoomEnd>> = {
  4000: 'broken',
  4001: 'full',
  4002: 'noRoom',
  4003: 'taken',
  4004: 'replaced',
  4005: 'expired',
  4006: 'broken',
  4007: 'spent',
}

const FIRST_RETRY_MS = 500
const LONGEST_RETRY_MS = 15_000
/** How long an attempt to connect may take, and how long the first connection is tried for in all. */
const CONNECT_MS = 10_000
const GIVE_UP_MS = 15_000
const PING_EVERY_MS = 25_000
const PONG_WITHIN_MS = 10_000

export interface RelayOptions {
  /** The relay's address, `ws://` or `wss://`, with no slash at the end. */
  readonly url: string
  readonly room: string
  /** This player's secret for their seat; the same one gets the same seat back. */
  readonly token: string
  /** Only a new room, or only an existing one; either if left out. */
  readonly open?: Open
  readonly since?: number
}

export class RoomRefused extends Error {
  constructor(readonly reason: RoomEnd | 'unreachable') {
    super(`The relay gave no seat: ${reason}.`)
  }
}

export interface RelayTransport extends RoomTransport {
  readonly ended: Promise<RoomEnd>
}

/**
 * Connects to a room and resolves once the relay has given a seat; rejects with `RoomRefused`.
 * Entries are held until the first `onMessage`, so none is lost before the session listens.
 */
export function connectRelay({ url, room, token, open, since = 0 }: RelayOptions): Promise<RelayTransport> {
  const inbox = new OrderedInbox(since)
  const presence = new Listeners<Presence>()
  const connection = new Listeners<boolean>()
  const outbox = new Map<string, unknown>()
  const idPrefix = newSecret()
  let ids = 0
  let socket: WebSocket | null = null
  let seat: Seat | null = null
  let rivalOnline = false
  let limit: number | undefined
  let connected = true
  let synced = false
  let done = false
  let attempt = 0
  let heard = false
  let held: ServerFrame[] | null = []
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let connectTimer: ReturnType<typeof setTimeout> | undefined
  let pongTimer: ReturnType<typeof setTimeout> | undefined

  let markReady: () => void = () => {}
  const ready = new Promise<void>((resolve) => {
    markReady = resolve
  })
  let markEnded: (reason: RoomEnd) => void = () => {}
  const ended = new Promise<RoomEnd>((resolve) => {
    markEnded = resolve
  })
  let seated: (transport: RelayTransport) => void = () => {}
  let refused: (reason: RoomRefused) => void = () => {}
  const result = new Promise<RelayTransport>((resolve, reject) => {
    seated = resolve
    refused = reject
  })

  const transmit = (id: string, body: unknown) => socket?.send(JSON.stringify({ kind: 'send', id, body } satisfies ClientFrame))

  function setConnected(now: boolean): void {
    if (now === connected) return
    connected = now
    connection.emit(now)
  }

  function handle(frame: ServerFrame): void {
    switch (frame.kind) {
      case 'entry':
        if (frame.entry.from === seat) outbox.delete(frame.id)
        inbox.push(frame.entry)
        return
      case 'synced':
        synced = true
        for (const [id, body] of outbox) transmit(id, body)
        markReady()
        setConnected(true)
        return
      case 'presence':
        if (frame.seat === seat || frame.online === rivalOnline) return
        rivalOnline = frame.online
        presence.emit({ seat: frame.seat, online: frame.online })
        return
    }
  }

  function receive(frame: ServerFrame): void {
    if (frame.kind !== 'welcome') {
      if (held) held.push(frame)
      else handle(frame)
      return
    }
    clearTimeout(connectTimer)
    attempt = 0
    const first = seat === null
    seat = frame.seat
    limit = frame.limit
    if (first) {
      rivalOnline = frame.rivalOnline
      clearTimeout(giveUpTimer)
      seated(transportFor(frame.seat))
    } else {
      receive({ kind: 'presence', seat: otherSeat(seat), online: frame.rivalOnline })
    }
  }

  function connect(): void {
    clearTimeout(retryTimer)
    retryTimer = undefined
    // Once seated, a room that has gone must not be made again.
    const mode = seat ? 'join' : open
    let next: WebSocket
    try {
      next = new WebSocket(`${url}/room/${room}?since=${inbox.seq}${mode ? `&open=${mode}` : ''}`, [SUBPROTOCOL, token])
    } catch {
      lost()
      return
    }
    socket = next
    connectTimer = setTimeout(lost, CONNECT_MS)
    next.onmessage = ({ data }) => {
      if (next !== socket) return
      heard = true
      if (data !== PONG) receive(JSON.parse(data as string) as ServerFrame)
    }
    next.onclose = ({ code }) => {
      if (next !== socket) return
      const reason = FINAL_CLOSE[code]
      if (!reason) lost()
      else if (seat) {
        stop()
        markEnded(reason)
      } else {
        stop()
        refused(new RoomRefused(reason))
      }
    }
  }

  /** The connection is gone, or as good as gone: try again soon, and less often each time. */
  function lost(): void {
    detach()
    if (done) return
    if (seat) setConnected(false)
    const wait = Math.min(FIRST_RETRY_MS * 2 ** attempt, LONGEST_RETRY_MS)
    attempt += 1
    // Somewhere between half and all of it, so two players cut off together don't return in step.
    retryTimer = setTimeout(connect, wait * (0.5 + Math.random() / 2))
  }

  function detach(): void {
    clearTimeout(connectTimer)
    clearTimeout(pongTimer)
    const old = socket
    socket = null
    synced = false
    // An old connection's "synced" says nothing about the next one. Its entries are still good.
    held = held?.filter(({ kind }) => kind === 'entry') ?? null
    old?.close(1000)
  }

  /** A dead connection can look open for minutes, so ask for a sign of life. */
  function check(): void {
    if (socket?.readyState !== WebSocket.OPEN) return
    clearTimeout(pongTimer)
    heard = false
    socket.send(PING)
    pongTimer = setTimeout(() => {
      if (!heard) lost()
    }, PONG_WITHIN_MS)
  }

  /** The network is back, or the tab is in front again: don't wait for the next retry or ping. */
  function wake(): void {
    if (document.visibilityState === 'hidden') return
    if (retryTimer !== undefined) {
      attempt = 0
      connect()
    } else check()
  }

  /** The device has no network, so don't wait for a ping to find out. */
  function cutOff(): void {
    if (seat && retryTimer === undefined) lost()
  }

  function stop(): void {
    done = true
    detach()
    clearTimeout(retryTimer)
    clearTimeout(giveUpTimer)
    clearInterval(pingTimer)
    window.removeEventListener('online', wake)
    window.removeEventListener('offline', cutOff)
    document.removeEventListener('visibilitychange', wake)
  }

  const transportFor = (mySeat: Seat): RelayTransport => {
    let closed = false
    return {
      seat: mySeat,
      ready,
      ended,
      get limit() {
        return limit
      },
      send(body) {
        if (closed) throw new Error('This connection is closed.')
        if (done) return
        ids += 1
        const id = `${idPrefix}-${ids}`
        outbox.set(id, body)
        if (synced) transmit(id, body)
      },
      onMessage(handler: (entry: LogEntry) => void) {
        const unsubscribe = inbox.subscribe(handler)
        const waiting = held ?? []
        held = null
        waiting.forEach(handle)
        return unsubscribe
      },
      onPresence(handler) {
        const unsubscribe = presence.add(handler)
        handler({ seat: otherSeat(mySeat), online: rivalOnline })
        return unsubscribe
      },
      onConnection: (handler) => connection.add(handler),
      close() {
        closed = true
        if (!done) stop()
      },
    }
  }

  const giveUpTimer = setTimeout(() => {
    stop()
    refused(new RoomRefused('unreachable'))
  }, GIVE_UP_MS)
  const pingTimer = setInterval(check, PING_EVERY_MS)
  window.addEventListener('online', wake)
  window.addEventListener('offline', cutOff)
  document.addEventListener('visibilitychange', wake)
  connect()
  return result
}
