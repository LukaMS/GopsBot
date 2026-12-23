/**
 * What travels between the relay and a browser (plan P7.3). The web app imports the types from here
 * and keeps its own copy of the constants, which `web/src/test/relayTransport.test.ts` compares.
 *
 * To connect: `wss://<relay>/room/<code>?since=<N>&open=<create|join>`, with the WebSocket
 * subprotocols `[SUBPROTOCOL, <seat token>]`. The token goes there because a browser can't set
 * headers and an address may end up in a log.
 *
 * - `since`: the last sequence number this client has (default 0); it is sent every later entry.
 * - `open=create`: only a new room (`taken` if the code is in use). `open=join`: only an existing one
 *   (`noRoom`). Neither: either. A token that already holds a seat gets it back in every case.
 *
 * The relay reads only the envelope. `body` is the app's own business and is never looked at.
 * What the relay adds of its own is who sent an entry, its number, and `away`.
 */
export type Seat = 'host' | 'guest'
export type Open = 'create' | 'join'

export interface Entry {
  readonly seq: number
  readonly from: Seat
  readonly body: unknown
  /**
   * How long the other seat had been gone when the relay logged this, in milliseconds; 0 if it was
   * connected or never taken. Never more than the sender's own connection had lasted, so time in
   * which the relay or the sender was down isn't held against the other player.
   */
  readonly away: number
}

/** From the browser. `id` is the sender's own name for the message: sending it twice logs it once. */
export interface ClientFrame {
  readonly kind: 'send'
  readonly id: string
  readonly body: unknown
}

/**
 * From the relay. A connection gets `welcome`, the entries it missed, `synced`, then everything live.
 * `limit` is how many entries the room's log can hold; the next message after that ends the room (`spent`).
 */
export type ServerFrame =
  | { readonly kind: 'welcome'; readonly seat: Seat; readonly rivalOnline: boolean; readonly limit: number }
  | { readonly kind: 'entry'; readonly id: string; readonly entry: Entry }
  | { readonly kind: 'synced' }
  | { readonly kind: 'presence'; readonly seat: Seat; readonly online: boolean }

export const SUBPROTOCOL = 'gops-relay.v1'

/** Sent as bare text and answered without waking the room. A client that stops sending it is taken for gone. */
export const PING = 'ping'
export const PONG = 'pong'

/** Why the relay closed a connection. After `silent` the client should reconnect; the others are final. */
export const CLOSE = {
  malformed: 4000,
  full: 4001,
  noRoom: 4002,
  taken: 4003,
  /** The same seat connected again from somewhere else. */
  replaced: 4004,
  expired: 4005,
  tooBig: 4006,
  /** The room has logged all the messages it may. */
  spent: 4007,
  silent: 4008,
} as const
