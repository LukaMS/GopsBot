// @vitest-environment jsdom
import * as frames from '../../../relay/src/frames'
import type { ClientFrame, ServerFrame } from '../../../relay/src/frames'
import type { LogEntry } from '../net/protocol'
import { FINAL_CLOSE, PING, PONG, RoomRefused, SUBPROTOCOL, connectRelay, type RelayOptions, type RelayTransport } from '../net/relayTransport'

/** A WebSocket the test plays the relay for. */
class FakeSocket {
  static readonly OPEN = 1
  static all: FakeSocket[] = []
  static get last() {
    return FakeSocket.all[FakeSocket.all.length - 1]
  }

  readyState = 0
  sent: string[] = []
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null

  constructor(readonly url: string, readonly protocols: string[]) {
    FakeSocket.all.push(this)
  }

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    this.readyState = 3
  }

  /** The relay's side. */
  give(...list: ServerFrame[]) {
    this.readyState = 1
    for (const frame of list) this.onmessage?.({ data: JSON.stringify(frame) })
  }

  drop(code = 1006) {
    this.readyState = 3
    this.onclose?.({ code })
  }

  get messages() {
    return this.sent.filter((data) => data !== PING).map((data) => JSON.parse(data) as ClientFrame)
  }
}

const OPTIONS: RelayOptions = { url: 'wss://relay.test', room: 'ABC234', token: 'a-secret-seat-token' }
const welcome = (rivalOnline = false): ServerFrame => ({ kind: 'welcome', seat: 'host', rivalOnline, limit: 2000 })
const synced: ServerFrame = { kind: 'synced' }
const entry = (seq: number, body: unknown, from: 'host' | 'guest' = 'guest', id = `${from}-${seq}`): ServerFrame => ({ kind: 'entry', id, entry: { seq, from, body, away: 0 } })

/** Closed after each test: an open connection reacts to the next test's `online` event. */
let opened: RelayTransport[] = []

async function sitDown(options: Partial<RelayOptions> = {}) {
  const pending = connectRelay({ ...OPTIONS, ...options })
  FakeSocket.last.give(welcome(), synced)
  const transport = await pending
  opened.push(transport)
  const got: LogEntry[] = []
  transport.onMessage((each) => got.push(each))
  return { transport, got, first: FakeSocket.last }
}

/** Runs the wait before the next attempt, whose length is random, and no longer: an attempt left alone for 10 s times out. */
const nextAttempt = async () => {
  const count = FakeSocket.all.length
  for (let waited = 0; waited < 15_000 && FakeSocket.all.length === count; waited += 50) await vi.advanceTimersByTimeAsync(50)
  expect(FakeSocket.all.length).toBeGreaterThan(count)
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeSocket.all = []
  vi.stubGlobal('WebSocket', FakeSocket)
})
afterEach(() => {
  for (const transport of opened) transport.close()
  opened = []
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the relay’s frames', () => {
  it('agree with the relay’s own', () => {
    expect([SUBPROTOCOL, PING, PONG]).toEqual([frames.SUBPROTOCOL, frames.PING, frames.PONG])
    const { silent, malformed, tooBig, ...final } = frames.CLOSE
    expect(FINAL_CLOSE).toEqual({ ...Object.fromEntries(Object.entries(final).map(([reason, code]) => [code, reason])), [malformed]: 'broken', [tooBig]: 'broken' })
    expect(FINAL_CLOSE[silent]).toBeUndefined()
  })
})

describe('an online room’s transport', () => {
  it('asks for the room with its token out of the address, and holds entries until someone listens', async () => {
    const pending = connectRelay({ ...OPTIONS, open: 'create' })
    const socket = FakeSocket.last
    expect(socket.url).toBe('wss://relay.test/room/ABC234?since=0&open=create')
    expect(socket.protocols).toEqual([SUBPROTOCOL, OPTIONS.token])
    socket.give(welcome(), entry(1, 'one'), entry(2, 'two'), synced)
    const transport = await pending
    opened.push(transport)
    expect(transport.seat).toBe('host')
    let ready = false
    void transport.ready.then(() => { ready = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(ready).toBe(false)
    const got: unknown[] = []
    transport.onMessage(({ seq, body }) => got.push([seq, body]))
    expect(got).toEqual([[1, 'one'], [2, 'two']])
    await vi.advanceTimersByTimeAsync(0)
    expect(ready).toBe(true)
  })

  it('reconnects by itself, asks for what it missed and delivers each entry once', async () => {
    const { got, first } = await sitDown({ open: 'create' })
    first.give(entry(1, 'one'))
    first.drop()
    await nextAttempt()
    // The room exists now, so it's joined; making it again would be a different match.
    expect(FakeSocket.last.url).toBe('wss://relay.test/room/ABC234?since=1&open=join')
    expect(FakeSocket.last.protocols[1]).toBe(OPTIONS.token)
    FakeSocket.last.give(welcome(), entry(1, 'one'), entry(2, 'two'), synced, entry(3, 'three'))
    expect(got.map(({ body }) => body)).toEqual(['one', 'two', 'three'])
  })

  it('resends only what the relay hasn’t logged, in order and under the same id', async () => {
    const { transport, first } = await sitDown()
    transport.send('logged')
    transport.send('answer lost')
    transport.send('never arrived')
    const [logged, lost, never] = first.messages
    first.give(entry(1, 'logged', 'host', logged.id))
    first.drop()
    transport.send('sent while away')
    await nextAttempt()
    const second = FakeSocket.last
    second.give(welcome(), entry(2, 'answer lost', 'host', lost.id))
    expect(second.messages).toEqual([])
    second.give(synced)
    expect(second.messages.map(({ body }) => body)).toEqual(['never arrived', 'sent while away'])
    expect(second.messages[0].id).toBe(never.id)
    expect(new Set([logged.id, lost.id, never.id, second.messages[1].id]).size).toBe(4)
  })

  it('waits longer after each failed attempt, up to 15 seconds, and starts over once connected', async () => {
    const { first } = await sitDown()
    vi.spyOn(Math, 'random').mockReturnValue(1)
    const waits: number[] = []
    first.drop()
    for (let attempt = 0; attempt < 7; attempt += 1) {
      const count = FakeSocket.all.length
      let waited = 0
      while (FakeSocket.all.length === count) {
        await vi.advanceTimersByTimeAsync(100)
        waited += 100
      }
      waits.push(waited)
      if (attempt < 6) FakeSocket.last.drop()
    }
    expect(waits).toEqual([500, 1000, 2000, 4000, 8000, 15_000, 15_000])
    FakeSocket.last.give(welcome(), synced)
    FakeSocket.last.drop()
    const count = FakeSocket.all.length
    await vi.advanceTimersByTimeAsync(500)
    expect(FakeSocket.all.length).toBe(count + 1)
    vi.restoreAllMocks()
  })

  it('doesn’t wait when the network comes back', async () => {
    const { first } = await sitDown()
    first.drop()
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await nextAttempt()
      FakeSocket.last.drop()
    }
    const count = FakeSocket.all.length
    window.dispatchEvent(new Event('online'))
    expect(FakeSocket.all.length).toBe(count + 1)
  })

  it('pings, and gives up a connection that has gone quiet', async () => {
    const { first } = await sitDown()
    await vi.advanceTimersByTimeAsync(25_000)
    expect(first.sent).toEqual([PING])
    first.onmessage?.({ data: PONG })
    await vi.advanceTimersByTimeAsync(25_000)
    expect(first.sent).toEqual([PING, PING])
    expect(FakeSocket.all).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(first.readyState).toBe(3)
    expect(FakeSocket.all).toHaveLength(2)
  })

  it('reports the other seat, and says so at once to a late listener', async () => {
    const { transport, first } = await sitDown()
    const seen: boolean[] = []
    transport.onPresence(({ online }) => seen.push(online))
    first.give({ kind: 'presence', seat: 'guest', online: true })
    const late: boolean[] = []
    transport.onPresence(({ online }) => late.push(online))
    expect(late).toEqual([true])
    first.drop()
    await nextAttempt()
    FakeSocket.last.give(welcome(false), synced)
    // Each listener hears first how it is now: nobody was there yet.
    expect(seen).toEqual([false, true, false])
  })

  it('says how many entries the relay lets the room have', async () => {
    const { transport } = await sitDown()
    expect(transport.limit).toBe(2000)
  })

  it('says when its own connection is lost and back, and doesn’t wait for a ping when the network goes', async () => {
    const { transport } = await sitDown()
    const seen: boolean[] = []
    transport.onConnection?.((connected) => seen.push(connected))
    window.dispatchEvent(new Event('offline'))
    expect(seen).toEqual([false])
    // Attempts that fail say nothing new.
    await nextAttempt()
    FakeSocket.last.drop()
    await nextAttempt()
    FakeSocket.last.give(welcome())
    expect(seen).toEqual([false])
    FakeSocket.last.give(synced)
    expect(seen).toEqual([false, true])
  })

  it.each([['full', 4001], ['noRoom', 4002], ['taken', 4003]] as const)('is refused when the relay says %s, and doesn’t try again', async (reason, code) => {
    const pending = connectRelay(OPTIONS)
    const refusal = expect(pending).rejects.toEqual(new RoomRefused(reason))
    FakeSocket.last.drop(code)
    await refusal
    await vi.advanceTimersByTimeAsync(60_000)
    expect(FakeSocket.all).toHaveLength(1)
  })

  it('gives up on a relay it never reaches', async () => {
    const pending = connectRelay(OPTIONS)
    const refusal = expect(pending).rejects.toMatchObject({ reason: 'unreachable' })
    for (let second = 0; second < 15; second += 1) {
      if (FakeSocket.last.readyState !== 3) FakeSocket.last.drop()
      await vi.advanceTimersByTimeAsync(1000)
    }
    await refusal
    const count = FakeSocket.all.length
    expect(count).toBeGreaterThan(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(FakeSocket.all).toHaveLength(count)
  })

  it('ends when its seat is gone, but only retries after a silent spell', async () => {
    const { transport, first } = await sitDown()
    first.drop(4008)
    await nextAttempt()
    FakeSocket.last.give(welcome(), synced)
    FakeSocket.last.drop(4005)
    await expect(transport.ended).resolves.toBe('expired')
    const count = FakeSocket.all.length
    expect(() => transport.send('too late')).not.toThrow()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(FakeSocket.all).toHaveLength(count)
  })

  it('stops everything when closed', async () => {
    const { transport, first } = await sitDown()
    transport.close()
    expect(first.readyState).toBe(3)
    expect(() => transport.send(1)).toThrow(/closed/)
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(FakeSocket.all).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
