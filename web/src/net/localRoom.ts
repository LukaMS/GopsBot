import { FULL_DECK, STANDARD_ORDER, STANDARD_TIES, isDeckSize, isPrizeOrder, isTieRule } from '../game/engine'
import { isValidName, type MatchRules, type Seat } from './protocol'
import { connectBroadcast, type RoomTransport } from './transport'

/**
 * A friend match between two tabs of one browser (`?friend=local`, plan 7.2). There is one such
 * room per browser. The first tab to open it is the host and the second the guest.
 */

export interface FriendLink {
  /** This tab's display name (`&name=`), or `null` for the seat's default. */
  readonly name: string | null
  /** The host tab's rules, from the same `cards`, `ties` and `order` a challenge link uses. */
  readonly rules: MatchRules
  /** The online room (`?room=`, plan P7.3); without one, the table is between two tabs. */
  readonly room?: string
}

/** Reads `?friend=local`. A name or rule it can't use falls back to the default. */
export function parseFriendLink(search: string): FriendLink | null {
  const params = new URLSearchParams(search)
  return params.get('friend') === 'local' ? readPlayer(params) : null
}

/** The name and rules in a friend link. */
export function readPlayer(params: URLSearchParams): Pick<FriendLink, 'name' | 'rules'> {
  const name = params.get('name')?.trim() ?? ''
  const deckSize = Number(params.get('cards'))
  const tieRule = params.get('ties')
  const prizeOrder = params.get('order')
  return {
    name: name !== '' && isValidName(name) ? name : null,
    rules: {
      deckSize: isDeckSize(deckSize) ? deckSize : FULL_DECK,
      tieRule: isTieRule(tieRule) ? tieRule : STANDARD_TIES,
      prizeOrder: isPrizeOrder(prizeOrder) ? prizeOrder : STANDARD_ORDER,
    },
  }
}

/** A seat at a friend's table, connected and held until `release`. */
export interface FriendSeat {
  readonly room: string
  readonly seat: Seat
  readonly transport: RoomTransport
  readonly release: () => void
}

/** Why there is no seat, in words for the player: a title and a sentence or two. */
export class SeatProblem extends Error {
  constructor(readonly title: string, message: string) {
    super(message)
  }
}

/** Takes a seat, or `null` when both are taken. */
export type TakeSeat = () => Promise<FriendSeat | null>

const LOCAL_ROOM = 'LOCAL'

/** Holds a browser-wide lock until released (or the tab closes); `null` if another tab has it. */
function holdLock(name: string): Promise<(() => void) | null> {
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(name, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(null)
          return undefined
        }
        return new Promise<void>((release) => resolve(release))
      })
      .catch(reject)
  })
}

export const takeLocalSeat: TakeSeat = async () => {
  if (!('locks' in navigator) || typeof BroadcastChannel === 'undefined') throw new Error('This browser can’t share a table between two tabs.')
  for (const seat of ['host', 'guest'] as const) {
    const release = await holdLock(`gops-friend:${LOCAL_ROOM}:${seat}`)
    if (release) return { room: LOCAL_ROOM, seat, transport: connectBroadcast(LOCAL_ROOM, seat), release }
  }
  return null
}
