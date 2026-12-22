import { SeatProblem, readPlayer, type FriendLink, type TakeSeat } from './localRoom'
import { newSecret } from './protocol'
import { RoomRefused, connectRelay } from './relayTransport'
import type { RoomEnd } from './transport'

/**
 * A friend match between two browsers anywhere (`?room=CODE`, plan P7.3), over the relay at
 * `VITE_RELAY_URL`. The first to open a room is the host. The lobby that makes the codes is P7.4.
 */

/** The same shape as in relay/src/index.ts. */
const ROOM_CODE = /^[A-Z0-9]{4,12}$/

export function isRoomCode(value: string): boolean {
  return ROOM_CODE.test(value)
}

/** Reads `?room=CODE`, in either case. The code isn't checked here, so that a mistyped one can be named. */
export function parseRoomLink(search: string): (FriendLink & { readonly room: string }) | null {
  const params = new URLSearchParams(search)
  const room = params.get('room')?.trim().toUpperCase()
  return room ? { room, ...readPlayer(params) } : null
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

/** Takes a seat in an online room. Each call is a new visitor; keeping the token through a reload is plan P7.5. */
export function takeOnlineSeat(room: string): TakeSeat {
  return async () => {
    const url = relayUrl()
    if (!url) throw new SeatProblem('Online play isn’t set up.', 'This copy of the game has no relay to connect two players. Everything else works as usual.')
    if (!isRoomCode(room)) throw new SeatProblem('That isn’t a room code.', 'A code is made of letters and digits only, such as K7MW3P. Check it with your friend.')
    try {
      const transport = await connectRelay({ url, room, token: newSecret() })
      return { room, seat: transport.seat, transport, release: () => {} }
    } catch (caught) {
      throw caught instanceof RoomRefused ? endedProblem(caught.reason) : caught
    }
  }
}
