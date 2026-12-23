import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { CLOSE, SUBPROTOCOL, type Seat, type ServerFrame } from '../src/frames'
import { IDLE_MS, MESSAGES_PER_ROOM, MESSAGE_BYTES, SILENT_MS } from '../src/room'

const SITE = 'https://lukams.github.io'
const ANA = 'ana-secret-token-1'
const BEN = 'ben-secret-token-1'
const CAT = 'cat-secret-token-1'

let rooms = 0
const newRoom = () => `ROOM${(rooms += 1)}`
const stubOf = (room: string) => env.ROOMS.getByName(room)

function request(path: string, token: string, headers: Record<string, string> = {}) {
  return exports.default.fetch(new Request(`https://relay.test${path}`, { headers: { Upgrade: 'websocket', Origin: SITE, 'Sec-WebSocket-Protocol': `${SUBPROTOCOL}, ${token}`, ...headers } }))
}

/** A bare client that records what it is sent. */
class Client {
  readonly frames: ServerFrame[] = []
  readonly text: string[] = []
  closed: number | null = null

  constructor(readonly socket: WebSocket) {
    socket.addEventListener('message', ({ data }) => {
      if (data === 'pong') this.text.push(data)
      else this.frames.push(JSON.parse(data as string) as ServerFrame)
    })
    socket.addEventListener('close', ({ code }) => {
      this.closed = code
    })
    socket.accept()
  }

  say(id: string, body: unknown) {
    this.socket.send(JSON.stringify({ kind: 'send', id, body }))
  }

  /** The log entries received, as "seq:from:body". */
  get entries() {
    return this.frames.flatMap((frame) => (frame.kind === 'entry' ? [`${frame.entry.seq}:${frame.entry.from}:${JSON.stringify(frame.entry.body)}`] : []))
  }

  /** The stamp on the last entry received, in whole seconds. */
  get away() {
    return this.frames.flatMap((frame) => (frame.kind === 'entry' ? [Math.floor(frame.entry.away / 1000)] : [])).at(-1)
  }

  get seat(): Seat | undefined {
    return this.frames.flatMap((frame) => (frame.kind === 'welcome' ? [frame.seat] : []))[0]
  }

  get presence() {
    return this.frames.flatMap((frame) => (frame.kind === 'presence' ? [`${frame.seat}:${frame.online}`] : []))
  }
}

async function connect(room: string, token: string, query = '') {
  const response = await request(`/room/${room}${query}`, token)
  expect(response.status).toBe(101)
  expect(response.headers.get('Sec-WebSocket-Protocol')).toBe(SUBPROTOCOL)
  return new Client(response.webSocket!)
}

const until = (check: () => void) => vi.waitFor(check, { timeout: 3000, interval: 5 })
const synced = (client: Client) => until(() => expect(client.frames.some(({ kind }) => kind === 'synced')).toBe(true))
const closed = (client: Client, code: number) => until(() => expect(client.closed).toBe(code))

async function twoSeats(room = newRoom()) {
  const ana = await connect(room, ANA)
  const ben = await connect(room, BEN)
  await Promise.all([synced(ana), synced(ben)])
  return { room, ana, ben }
}

afterEach(() => vi.useRealTimers())

describe('seats', () => {
  it('gives the first token the host’s seat, the second the guest’s, and turns a third away', async () => {
    const { room, ana, ben } = await twoSeats()
    expect([ana.seat, ben.seat]).toEqual(['host', 'guest'])
    expect(ana.frames[0]).toEqual({ kind: 'welcome', seat: 'host', rivalOnline: false, limit: MESSAGES_PER_ROOM })
    expect(ben.frames[0]).toEqual({ kind: 'welcome', seat: 'guest', rivalOnline: true, limit: MESSAGES_PER_ROOM })
    const cat = await connect(room, CAT)
    await closed(cat, CLOSE.full)
    expect(cat.frames).toEqual([])
  })

  it('keeps a seat for its token after its player leaves', async () => {
    const { room, ana, ben } = await twoSeats()
    ana.socket.close(1000)
    await until(() => expect(ben.presence).toEqual(['host:false']))
    // The relay answers the close; without that a browser waits for minutes to see it.
    await closed(ana, 1000)
    await closed(await connect(room, CAT), CLOSE.full)
    const back = await connect(room, ANA)
    await until(() => expect(back.seat).toBe('host'))
    await until(() => expect(ben.presence).toEqual(['host:false', 'host:true']))
  })

  it('moves a seat to its newest connection without calling it away', async () => {
    const { room, ana, ben } = await twoSeats()
    const second = await connect(room, ANA)
    await closed(ana, CLOSE.replaced)
    second.say('a', 1)
    await until(() => expect(ben.entries).toEqual(['1:host:1']))
    expect(ben.presence).toEqual(['host:true'])
  })

  it('tells creating from joining, and stores nothing for a code nobody made', async () => {
    const room = newRoom()
    await closed(await connect(room, BEN, '?open=join'), CLOSE.noRoom)
    await runInDurableObject(stubOf(room), (_, state) => {
      expect(state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name IN ('seats', 'log')").toArray()).toEqual([])
    })
    const ana = await connect(room, ANA, '?open=create')
    await synced(ana)
    await closed(await connect(room, CAT, '?open=create'), CLOSE.taken)
    // A retry of the same create, whose answer was lost, still gets the seat.
    await synced(await connect(room, ANA, '?open=create'))
    const ben = await connect(room, BEN, '?open=join')
    await until(() => expect(ben.seat).toBe('guest'))
  })
})

describe('the log', () => {
  it('numbers every message and sends it to both seats, the sender included', async () => {
    const { ana, ben } = await twoSeats()
    ana.say('a1', { type: 'hello', deep: [null, 'é'] })
    await until(() => expect(ben.entries).toHaveLength(1))
    ben.say('b1', 'anything')
    const expected = ['1:host:{"type":"hello","deep":[null,"é"]}', '2:guest:"anything"']
    for (const client of [ana, ben]) await until(() => expect(client.entries).toEqual(expected))
  })

  it('sends a returning client what it missed, then "synced"', async () => {
    const { room, ana, ben } = await twoSeats()
    ben.socket.close(1000)
    for (const id of ['1', '2', '3']) ana.say(id, id)
    await until(() => expect(ana.entries).toHaveLength(3))
    const back = await connect(room, BEN, '?since=1')
    await synced(back)
    expect(back.entries).toEqual(['2:host:"2"', '3:host:"3"'])
    expect(back.frames.at(-1)).toEqual({ kind: 'synced' })
  })

  it('logs a message sent twice once, and tells the sender where it is', async () => {
    const { room, ana, ben } = await twoSeats()
    ana.say('same', 1)
    await until(() => expect(ana.entries).toHaveLength(1))
    const back = await connect(room, ANA, '?since=1')
    back.say('same', 1)
    await until(() => expect(back.entries).toEqual(['1:host:1']))
    // The other seat may use the same id.
    ben.say('same', 2)
    await until(() => expect(ben.entries).toEqual(['1:host:1', '2:guest:2']))
  })

  it('survives hibernation: sockets, seats and numbering', async () => {
    const { room, ana, ben } = await twoSeats()
    ana.say('1', 'before')
    await until(() => expect(ben.entries).toHaveLength(1))
    await evictDurableObject(stubOf(room))
    ben.say('2', 'after')
    for (const client of [ana, ben]) await until(() => expect(client.entries).toEqual(['1:host:"before"', '2:guest:"after"']))
    await closed(await connect(room, CAT), CLOSE.full)
  })
})

describe('how long the other seat has been gone', () => {
  const start = Date.now()
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: start }))
  const at = (seconds: number) => vi.setSystemTime(start + seconds * 1000)
  async function say(client: Client, id: string) {
    const before = client.entries.length
    client.say(id, id)
    await until(() => expect(client.entries).toHaveLength(before + 1))
    return client.away
  }
  /** `waitFor` moves the faked clock on a little, so a time is right to a few seconds. */
  const about = (seconds: number) => expect.closeTo(seconds, -1) as number

  it('is stamped on every entry, and stays the same for whoever reads it later', async () => {
    const { room, ana, ben } = await twoSeats()
    at(100)
    expect(await say(ana, 'both here')).toBe(0)
    ben.socket.close(1000)
    await until(() => expect(ana.presence).toEqual(['guest:true', 'guest:false']))
    at(230)
    expect(await say(ana, 'alone')).toEqual(about(130))
    // Asleep and awake again in between.
    await evictDurableObject(stubOf(room))
    at(240)
    expect(await say(ana, 'still alone')).toEqual(about(140))
    const stamps = ana.frames.flatMap((frame) => (frame.kind === 'entry' ? [Math.floor(frame.entry.away / 1000)] : []))
    expect(stamps).toHaveLength(3)
    const back = await connect(room, BEN)
    await synced(back)
    expect(back.frames.flatMap((frame) => (frame.kind === 'entry' ? [Math.floor(frame.entry.away / 1000)] : []))).toEqual(stamps)
    at(400)
    expect(await say(ana, 'back')).toBe(0)
    expect(await say(back, 'here')).toBe(0)
  })

  it('counts from the sender’s own arrival if that was later', async () => {
    const { room, ana, ben } = await twoSeats()
    ben.socket.close(1000)
    await until(() => expect(ana.presence).toEqual(['guest:true', 'guest:false']))
    at(200)
    const again = await connect(room, ANA)
    await synced(again)
    at(230)
    expect(await say(again, 'x')).toEqual(about(30))
  })

  it('is nothing for a seat nobody has taken', async () => {
    const ana = await connect(newRoom(), ANA)
    await synced(ana)
    at(500)
    expect(await say(ana, 'x')).toBe(0)
  })
})

describe('limits', () => {
  it('only serves the site and localhost', async () => {
    const status = async (origin: string) => (await request(`/room/${newRoom()}`, ANA, { Origin: origin })).status
    expect(await status(SITE)).toBe(101)
    expect(await status('http://localhost:5173')).toBe(101)
    expect(await status('http://127.0.0.1:4173')).toBe(101)
    for (const origin of ['https://evil.example', 'https://lukams.github.io.evil.example', 'https://localhost.evil.example', 'null', '']) expect(await status(origin)).toBe(403)
  })

  it('refuses requests that aren’t a room connection', async () => {
    expect((await exports.default.fetch('https://relay.test/')).status).toBe(200)
    expect((await request('/room/abc', ANA)).status).toBe(404)
    expect((await request('/room/lower1', ANA)).status).toBe(404)
    expect((await request('/room/ABC234', ANA, { Upgrade: '' })).status).toBe(426)
    expect((await request('/room/ABC234', 'short')).status).toBe(400)
    expect((await request('/room/ABC234?since=-1', ANA)).status).toBe(400)
    expect((await request('/room/ABC234?open=maybe', ANA)).status).toBe(400)
  })

  it('takes a message of 2 KB and closes on a larger one, counted in bytes', async () => {
    const { ana, ben } = await twoSeats()
    const frame = (length: number) => JSON.stringify({ kind: 'send', id: 'x', body: 'a'.repeat(length) })
    const room = MESSAGE_BYTES - frame(0).length
    ana.socket.send(frame(room))
    await until(() => expect(ben.entries).toHaveLength(1))
    ana.socket.send(frame(room + 1))
    await closed(ana, CLOSE.tooBig)
    ben.say('y', 'é'.repeat(MESSAGE_BYTES / 2))
    await closed(ben, CLOSE.tooBig)
  })

  it('closes on anything that isn’t a message, and logs none of it', async () => {
    const { room, ben } = await twoSeats()
    for (const junk of ['{', 'null', '[]', '{"kind":"send","id":"x"}', '{"kind":"send","id":"","body":1}', '{"kind":"entry","id":"x","body":1}', new ArrayBuffer(4)]) {
      const ana = await connect(room, ANA)
      await synced(ana)
      ana.socket.send(junk)
      await closed(ana, CLOSE.malformed)
    }
    expect(ben.entries).toEqual([])
  })

  it('stops when the log is full', async () => {
    const { room, ana, ben } = await twoSeats()
    // All but the last are put in the log directly: sending them one by one takes seconds.
    await runInDurableObject(stubOf(room), (_, state) => {
      for (let seq = 1; seq < MESSAGES_PER_ROOM; seq += 1) state.storage.sql.exec("INSERT INTO log (seq, seat, id, body, away, at) VALUES (?, 'host', ?, '1', 0, ?)", seq, `m${seq}`, Date.now())
    })
    ben.say('the last', 1)
    await until(() => expect(ana.entries).toEqual([`${MESSAGES_PER_ROOM}:guest:1`]))
    ana.say('one more', 0)
    await Promise.all([closed(ana, CLOSE.spent), closed(ben, CLOSE.spent)])
    const back = await connect(room, BEN)
    await synced(back)
    expect(back.entries).toHaveLength(MESSAGES_PER_ROOM)
  })

  it('deletes a room after 24 idle hours, counted from the last thing that happened', async () => {
    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: start })
    const { room, ana, ben } = await twoSeats()
    const stub = stubOf(room)
    ana.say('1', 'hello')
    await until(() => expect(ben.entries).toHaveLength(1))
    ana.socket.close(1000)
    vi.setSystemTime(start + 60_000)
    ben.socket.close(1000)
    const lastSeen = () => runInDurableObject(stub, (_, state) => state.storage.sql.exec('SELECT MAX(seen) AS seen FROM seats').one().seen as number)
    await until(async () => expect(await lastSeen()).toBeGreaterThanOrEqual(start + 60_000))
    // `waitFor` moves the faked clock on a little, so read the exact time back.
    const left = await lastSeen()

    vi.setSystemTime(start + IDLE_MS)
    expect(await runDurableObjectAlarm(stub)).toBe(true)
    expect(await runInDurableObject(stub, (_, state) => state.storage.getAlarm())).toBe(left + IDLE_MS)

    vi.setSystemTime(left + IDLE_MS)
    expect(await runDurableObjectAlarm(stub)).toBe(true)
    await runInDurableObject(stub, async (_, state) => {
      expect(state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name IN ('seats', 'log')").toArray()).toEqual([])
      expect(await state.storage.getAlarm()).toBeNull()
    })
    await closed(await connect(room, ANA, '?since=1&open=join'), CLOSE.noRoom)
  })

  it('tells anyone still connected when the room is deleted', async () => {
    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: start })
    const { room, ana, ben } = await twoSeats()
    vi.setSystemTime(start + IDLE_MS)
    await runDurableObjectAlarm(stubOf(room))
    await Promise.all([closed(ana, CLOSE.expired), closed(ben, CLOSE.expired)])
  })

  it('drops a connection that stops pinging and tells the other seat', async () => {
    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: start })
    const { room, ana, ben } = await twoSeats()
    const stub = stubOf(room)
    ben.socket.send('ping')
    await until(() => expect(ben.text).toEqual(['pong']))
    // The runtime stamps pings with the real clock, so make Ana's connection old instead of moving time on.
    await runInDurableObject(stub, (_, state) => {
      for (const socket of state.getWebSockets()) socket.serializeAttachment({ ...(socket.deserializeAttachment() as object), connectedAt: start - SILENT_MS })
    })
    expect(await runDurableObjectAlarm(stub)).toBe(true)
    await closed(ana, CLOSE.silent)
    await until(() => expect(ben.presence).toEqual(['host:false']))
    expect(ben.closed).toBeNull()
  })
})
