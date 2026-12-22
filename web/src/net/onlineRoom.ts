import { SeatProblem, type TakeSeat } from './localRoom'
import { cryptoRandom, newSecret, type RandomBytes } from './protocol'
import { RoomRefused, connectRelay, type Open } from './relayTransport'
import type { RoomEnd } from './transport'

/**
 * A friend match between two browsers anywhere (`?room=CODE`, plan P7.3), over the relay at
 * `VITE_RELAY_URL`. The player who creates the room is the host; its code or link lets the guest in.
 */

/** What a code is made of: 32 letters and digits, without the pairs that look alike (0 and O, 1 and I). */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const ROOM_CODE = /^[A-HJ-NP-Z2-9]{6}$/

export function isRoomCode(value: string): boolean {
  return ROOM_CODE.test(value)
}

/** A code for a new room: one of a billion, so a clash with a room in use is no concern (and the relay would refuse it). */
export function newRoomCode(random: RandomBytes = cryptoRandom): string {
  return [...random(6)].map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('')
}

/** The code in what a player typed or pasted: in either case, with spaces or dashes, or a whole room link. `null` if there is none. */
export function readRoomCode(typed: string): string | null {
  const code = (/[?&]room=([^&#\s]+)/i.exec(typed)?.[1] ?? typed).replace(/[\s-]/g, '').toUpperCase()
  return isRoomCode(code) ? code : null
}

/** Reads `?room=CODE`, in either case. The code isn't checked here, so that a mistyped one can be named. */
export function parseRoomLink(search: string): string | null {
  return new URLSearchParams(search).get('room')?.trim().toUpperCase() || null
}

/** The link that invites a friend to a room, on whatever page the game is served from. */
export function roomUrl(href: string, room: string): string {
  const url = new URL(href)
  url.hash = ''
  url.search = `?room=${room}`
  return url.toString()
}

/** The relay's WebSocket address from what the build was given (`https://…` or `wss://…`), or `null` if there's none it can use. */
export function relayUrl(value: string | undefined = import.meta.env.VITE_RELAY_URL): string | null {
  const address = value?.trim().replace(/\/+$/, '').replace(/^http/, 'ws') ?? ''
  return /^wss?:\/\//.test(address) && URL.canParse(address) ? address : null
}

export function endedProblem(reason: RoomEnd | 'unreachable'): SeatProblem {
  switch (reason) {
    case 'full':
      return new SeatProblem('This room is full.', 'Two players already have its seats. Ask your friend for a new room.')
    case 'noRoom':
      return new SeatProblem('There’s no such room.', 'Check the code with your friend. A room is deleted after a day without play.')
    case 'taken':
      return new SeatProblem('That code is in use.', 'Someone else is playing in this room. Try another code.')
    case 'replaced':
      return new SeatProblem('You’re playing somewhere else.', 'Your seat was opened in another tab or on another device. Go on with the match there.')
    case 'expired':
      return new SeatProblem('This room has closed.', 'Nobody played in it for a day.')
    case 'spent':
      return new SeatProblem('This room is used up.', 'It has seen as many moves as a room can hold. Start a new one to play on.')
    case 'broken':
      return new SeatProblem('The match stopped.', 'The relay couldn’t read what this browser sent. Reload the page on both devices and start again.')
    case 'unreachable':
      return new SeatProblem('No connection.', 'The room can’t be reached right now. Check your internet connection and try again. The bots play offline.')
  }
}

/** What stands in the way of a room before anyone is asked for a seat, or `null`. */
export function roomProblem(room: string): SeatProblem | null {
  if (!relayUrl()) return new SeatProblem('Online play isn’t set up.', 'This copy of the game has no relay to connect two players. Everything else works as usual.')
  if (!isRoomCode(room)) return new SeatProblem('That isn’t a room code.', 'A code has 6 letters and digits, such as K7MW3P, and never 0, O, 1 or I. Check it with your friend.')
  return null
}

/** The seats taken since the page was loaded, so that leaving a room and coming back gives the same one. Keeping them through a reload is plan P7.5. */
const seatTokens = new Map<string, string>()

/** Takes a seat in an online room: the host's in a new one, or a free one in a room that exists. */
export function takeOnlineSeat(room: string, open: Open): TakeSeat {
  return async () => {
    const problem = roomProblem(room)
    const url = relayUrl()
    if (problem || !url) throw problem
    try {
      const token = seatTokens.get(room) ?? newSecret()
      const transport = await connectRelay({ url, room, token, open })
      seatTokens.set(room, token)
      return { room, seat: transport.seat, transport, release: () => {} }
    } catch (caught) {
      throw caught instanceof RoomRefused ? endedProblem(caught.reason) : caught
    }
  }
}
