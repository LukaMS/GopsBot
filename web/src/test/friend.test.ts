// @vitest-environment node
// The session needs no DOM, and jsdom's clamped timers make every simulated network hop slow.
import { applyBidPair, deckRanks, shuffledPrizes, startDrawnMatch, startMatch, type Rank } from '../game/engine'
import { FriendSession } from '../net/friendSession'
import { CLAIM_AFTER_MS, CLAIM_PROOF_MS, PROTOCOL_VERSION, STANDARD_RULES, MATCH_ENTRIES, bidCommitHash, dealSeed, drawPrize, matchId, seedCommitHash, type LogEntry, type MatchRules, type RandomBytes, type Seat } from '../net/protocol'
import { replay, viewSession, type FaultCode, type SessionState } from '../net/session'
import { MemoryRoom, connectBroadcast, nextTask, type ChannelFactory, type RoomTransport } from '../net/transport'

const ROOM = 'TESTRM'
const GAME0 = matchId(ROOM, 0)
const SPRINT: MatchRules = { deckSize: 7, tieRule: 'carry', prizeOrder: 'hidden' }
const HALF = '0123456789abcdef0123456789abcdef'
const NONCE = 'fedcba9876543210fedcba9876543210'

/** A seeded byte source, so the nonces and seed halves of a test are the same on every run. */
function seededBytes(seed: number): RandomBytes {
  let state = seed >>> 0
  return (length) => {
    const bytes = new Uint8Array(length)
    for (let index = 0; index < length; index += 1) {
      state = (state + 0x6d2b79f5) >>> 0
      let next = Math.imul(state ^ (state >>> 15), state | 1)
      next ^= next + Math.imul(next ^ (next >>> 7), next | 61)
      bytes[index] = (next ^ (next >>> 14)) & 0xff
    }
    return bytes
  }
}

/** A seeded card picker from a player's own hand. */
function picker(seed: number): (session: FriendSession) => Rank {
  const random = seededBytes(seed)
  return (session) => {
    const hand = session.view.match?.remainingHumanBids ?? []
    return hand[random(1)[0] % hand.length]
  }
}

function friend(room: MemoryRoom, seat: Seat, seed: number, since = 0): FriendSession {
  return new FriendSession({ room: ROOM, seat, name: seat === 'host' ? 'Ana' : 'Ben', transport: room.connect(seat, since), random: seededBytes(seed) })
}

async function startPair(rules: MatchRules = STANDARD_RULES) {
  const room = new MemoryRoom()
  const host = friend(room, 'host', 11)
  const guest = friend(room, 'guest', 22)
  await room.settle()
  expect(host.view.phase).toBe('lobby')
  expect(host.view.rival?.name).toBe('Ben')
  expect(guest.view.rival?.name).toBe('Ana')
  host.setRules(rules)
  await room.settle()
  expect(guest.view.rules).toEqual(rules)
  host.ready()
  guest.ready()
  await room.settle()
  return { room, host, guest }
}

/** Plays `count` rounds with each player's lowest card. */
async function eachRound(room: MemoryRoom, host: FriendSession, guest: FriendSession, count: number) {
  for (let index = 0; index < count; index += 1) {
    host.bid(host.view.match?.remainingHumanBids[0] as Rank)
    guest.bid(guest.view.match?.remainingHumanBids[0] as Rank)
    await room.settle()
  }
}

type Order = 'host-first' | 'guest-first' | 'together'

/** Each player's view must be the other's, seen from across the table. */
function expectMirrored(host: FriendSession, guest: FriendSession) {
  const mine = host.view.match
  const theirs = guest.view.match
  expect(mine && theirs).toBeTruthy()
  if (!mine || !theirs) return
  expect(theirs.humanScore).toBe(mine.botScore)
  expect(theirs.botScore).toBe(mine.humanScore)
  expect(theirs.remainingHumanBids).toEqual(mine.remainingBotBids)
  expect(theirs.remainingBotBids).toEqual(mine.remainingHumanBids)
  expect(theirs.revealedPrizes).toEqual(mine.revealedPrizes)
  expect(theirs.history.map((round) => [round.humanBid, round.botBid])).toEqual(mine.history.map((round) => [round.botBid, round.humanBid]))
  expect(guest.shared).toEqual(host.shared)
}

async function playMatch(room: MemoryRoom, host: FriendSession, guest: FriendSession, orders: (round: number) => Order) {
  const pickHost = picker(101)
  const pickGuest = picker(202)
  const played: [Rank, Rank][] = []
  while (host.view.phase === 'bidding') {
    const round = host.view.match?.round ?? 0
    const order = orders(round)
    const [first, second] = order === 'guest-first' ? [guest, host] : [host, guest]
    const firstBid = (first === host ? pickHost : pickGuest)(first)
    first.bid(firstBid)
    if (order !== 'together') {
      await room.settle()
      expect(first.view.phase).toBe('waiting')
      expect(first.view.myBid).toBe(firstBid)
      expect(second.view.phase).toBe('bidding')
      expect(second.view.rivalSealed).toBe(true)
      // The sealed bid is only a hash until both are sealed.
      expect(second.shared.reveals).toEqual({ host: null, guest: null })
      expect(second.view.match?.history).toHaveLength(round - 1)
    }
    const secondBid = (second === host ? pickHost : pickGuest)(second)
    second.bid(secondBid)
    await room.settle()
    played.push(first === host ? [firstBid, secondBid] : [secondBid, firstBid])
    expect(host.view.match?.history.length).toBe(round)
    expectMirrored(host, guest)
  }
  return played
}

/** The same match straight through the rules engine. */
function engineResult(state: SessionState, played: [Rank, Rank][]) {
  const { deckSize, tieRule, prizeOrder } = state.rules
  const prizes = state.match?.revealedPrizes ?? []
  const seed = state.seed as number
  let match = prizeOrder === 'open' ? startMatch(seed, deckSize, tieRule, prizeOrder) : startDrawnMatch(seed, prizes[0], deckSize, tieRule)
  for (const [hostBid, guestBid] of played) match = applyBidPair(match, hostBid, guestBid, prizes[match.round])
  return match
}

describe('a friend match over the loopback', () => {
  const ruleSets: [string, MatchRules][] = [
    ['13 cards', STANDARD_RULES],
    ['9 cards, ties discarded', { deckSize: 9, tieRule: 'discard', prizeOrder: 'hidden' }],
    ['7 cards, open hand', { deckSize: 7, tieRule: 'carry', prizeOrder: 'open' }],
  ]
  const orderings: [string, (round: number) => Order][] = [
    ['the host bids first', () => 'host-first'],
    ['the guest bids first', () => 'guest-first'],
    ['the first bidder changes each round', (round) => (['host-first', 'guest-first', 'together'] as const)[round % 3]],
  ]

  for (const [rulesName, rules] of ruleSets) {
    for (const [orderName, orders] of orderings) {
      it(`plays ${rulesName} to the end when ${orderName}`, async () => {
        const { room, host, guest } = await startPair(rules)
        expect(host.view.phase).toBe('bidding')
        expect(guest.view.phase).toBe('bidding')
        expect(host.view.match?.deckSize).toBe(rules.deckSize)
        expect(host.view.match?.tieRule).toBe(rules.tieRule)
        expect(host.view.match?.prizeOrder).toBe(rules.prizeOrder)

        const played = await playMatch(room, host, guest, orders)
        expect(played).toHaveLength(rules.deckSize)
        const expected = engineResult(host.shared, played)
        const hostView = host.view
        const guestView = guest.view
        expect(hostView.phase).toBe('finished')
        expect(guestView.phase).toBe('finished')
        expect(hostView.match).toEqual(expected)
        expect(guestView.match?.humanScore).toBe(expected.botScore)
        expect(guestView.match?.botScore).toBe(expected.humanScore)
        const hostResult = expected.winner === 'draw' ? 'draw' : expected.winner === 'human' ? 'win' : 'loss'
        const guestResult = hostResult === 'draw' ? 'draw' : hostResult === 'win' ? 'loss' : 'win'
        expect(hostView.outcome).toEqual({ result: hostResult, by: 'score' })
        expect(guestView.outcome).toEqual({ result: guestResult, by: 'score' })
        expect(host.shared.results).toEqual([
          expect.objectContaining({ game: 0, rules, hostScore: expected.humanScore, guestScore: expected.botScore, bids: played.map(([h, g]) => ({ host: h, guest: g })) }),
        ])
        expect(host.shared.fault).toBeNull()
        host.close()
        guest.close()
      })
    }
  }

  it('deals from both seed halves, and nobody bids before the deal', async () => {
    const room = new MemoryRoom()
    const host = friend(room, 'host', 1)
    const guest = friend(room, 'guest', 2)
    await room.settle()
    expect(() => host.bid(1)).toThrow()
    guest.ready() // the deal waits for the host
    await room.settle()
    expect(room.log.map((entry) => (entry.body as { type: string }).type)).toEqual(['hello', 'hello', 'ready'])
    expect(host.view.ready).toEqual({ me: false, rival: true })
    host.ready()
    await room.settle()
    const types = room.log.map((entry) => `${entry.from}:${(entry.body as { type: string }).type}`)
    expect(types).toEqual(['host:hello', 'guest:hello', 'guest:ready', 'host:ready', 'host:seed-commit', 'guest:seed', 'host:seed'])
    const { seedHalves, seed, seedCommit } = host.shared
    expect(seedCommit).toBe(seedCommitHash(GAME0, seedHalves.host as string))
    expect(host.secrets.seed?.half).toBe(seedHalves.host)
    expect(seed).toBe(dealSeed(GAME0, seedHalves.host as string, seedHalves.guest as string))
    expect(host.view.match?.seed).toBe(seed)
    expect(guest.view.match?.revealedPrizes).toEqual(host.view.match?.revealedPrizes)
    expect(host.view.phase).toBe('bidding')
    expect(() => host.setRules(STANDARD_RULES)).toThrow()
  })

  it('asks both players again when the rules change', async () => {
    const room = new MemoryRoom()
    const host = friend(room, 'host', 1)
    const guest = friend(room, 'guest', 2)
    await room.settle()
    host.ready()
    await room.settle()
    expect(guest.view.ready).toEqual({ me: false, rival: true })
    host.setRules(SPRINT)
    await room.settle()
    expect(guest.view.ready).toEqual({ me: false, rival: false })
    guest.ready()
    await room.settle()
    expect(host.view).toMatchObject({ phase: 'lobby', ready: { me: false, rival: true } })
    // The host's "ready" waits for its own change to be in the log.
    host.setRules({ ...SPRINT, prizeOrder: 'open' })
    host.ready()
    await room.settle()
    expect(host.view).toMatchObject({ phase: 'lobby', ready: { me: true, rival: false } })
    guest.ready()
    await room.settle()
    expect(guest.view.match).toMatchObject({ deckSize: 7, prizeOrder: 'open' })
    expect(guest.shared).toEqual(host.shared)
  })

  it('holds nobody to rules they had not seen when a change crosses their “ready”', async () => {
    const room = new MemoryRoom()
    const host = friend(room, 'host', 1)
    const guest = friend(room, 'guest', 2)
    await room.settle()
    host.ready()
    await room.settle()
    host.setRules(SPRINT)
    guest.ready() // sent before the change arrived
    await room.settle()
    expect(room.log.slice(-2).map((entry) => (entry.body as { type: string }).type)).toEqual(['rules', 'ready'])
    expect(guest.view).toMatchObject({ phase: 'lobby', rules: SPRINT, ready: { me: false, rival: false } })
    expect(guest.shared.fault).toBeNull()
  })

  it('keeps the rules both agreed to when a change crosses the second “ready”', async () => {
    const room = new MemoryRoom()
    const host = friend(room, 'host', 1)
    const guest = friend(room, 'guest', 2)
    await room.settle()
    host.ready()
    await room.settle()
    guest.ready()
    host.setRules(SPRINT) // the guest's "ready" is in the log already
    await room.settle()
    expect(host.view.phase).toBe('bidding')
    expect(host.view.match?.deckSize).toBe(13)
    expect(guest.shared).toEqual(host.shared)
  })

  it('plays a rematch with the seed roles swapped', async () => {
    const { room, host, guest } = await startPair({ deckSize: 7, tieRule: 'carry', prizeOrder: 'hidden' })
    await playMatch(room, host, guest, () => 'together')
    const firstSeed = host.shared.seed
    host.rematch()
    await room.settle()
    expect(guest.view.rematch).toEqual({ me: false, rival: true })
    expect(host.view.phase).toBe('finished')
    guest.rematch()
    await room.settle()
    expect(host.view.phase).toBe('lobby')
    expect(host.shared.game).toBe(1)
    expect(host.shared.committer).toBe('guest')
    expect(host.view.match).toBeNull()
    host.setRules({ deckSize: 9, tieRule: 'discard', prizeOrder: 'open' })
    await room.settle()
    host.ready()
    guest.ready()
    await room.settle()
    const tail = room.log.slice(-3).map((entry) => `${entry.from}:${(entry.body as { type: string }).type}`)
    expect(tail).toEqual(['guest:seed-commit', 'host:seed', 'guest:seed'])
    expect(host.shared.seed).not.toBe(firstSeed)
    expect(host.view.match?.deckSize).toBe(9)
    const played = await playMatch(room, host, guest, () => 'guest-first')
    expect(host.view.match).toEqual(engineResult(host.shared, played))
    expect(host.shared.results.map((result) => result.game)).toEqual([0, 1])
  })

  it('ends a match on a resignation, ignoring a bid that crossed it', async () => {
    const { room, host, guest } = await startPair()
    await eachRound(room, host, guest, 3)
    host.resign()
    guest.bid(guest.view.match?.remainingHumanBids[0] as Rank) // sent before the resignation reached the guest
    await room.settle()
    expect(room.log.slice(-2).map((entry) => `${entry.from}:${(entry.body as { type: string }).type}`)).toEqual(['host:resign', 'guest:commit'])
    expect(() => host.bid(1)).toThrow()
    room.post('host', { type: 'commit', round: 4, hash: 'c'.repeat(64) })
    room.post('host', { type: 'resign' })
    await room.settle()
    expect(host.view.outcome).toEqual({ result: 'loss', by: 'resign' })
    expect(guest.view.outcome).toEqual({ result: 'win', by: 'resign' })
    expect(guest.shared.fault).toBeNull()
    expect(guest.shared.results).toEqual([expect.objectContaining({ outcome: { winner: 'guest', by: 'resign' }, bids: host.shared.bids })])
    expect(host.shared.bids).toHaveLength(3)
    expect(() => host.resign()).toThrow()
    host.rematch()
    guest.rematch()
    await room.settle()
    expect(host.view.phase).toBe('lobby')
  })
})

// ---------------------------------------------------------------------------
// Faults: a scripted rival (Eve, in the guest seat) against an honest host

async function hostAgainstScript(options: { helloVersion?: number } = {}) {
  const room = new MemoryRoom()
  const host = friend(room, 'host', 5)
  room.post('guest', { type: 'hello', version: options.helloVersion ?? PROTOCOL_VERSION, name: 'Eve' })
  await room.settle()
  const eve = {
    commit(round: number, bid: number, nonce = NONCE) {
      room.post('guest', { type: 'commit', round, hash: bidCommitHash(GAME0, round, 'guest', bid, nonce) })
    },
    reveal(round: number, bid: number, nonce = NONCE) {
      room.post('guest', { type: 'reveal', round, bid, nonce })
    },
    async start() {
      host.ready()
      room.post('guest', { type: 'ready', rules: host.shared.rulesSeq })
      await room.settle()
      room.post('guest', { type: 'seed', half: HALF })
      await room.settle()
      expect(host.view.phase).toBe('bidding')
    },
    /** An honest round: the host bids `hostBid`, Eve `eveBid`. */
    async round(hostBid: Rank, eveBid: Rank) {
      const round = host.view.match?.round as number
      host.bid(hostBid)
      eve.commit(round, eveBid)
      await room.settle()
      eve.reveal(round, eveBid)
      await room.settle()
    },
  }
  return { room, host, eve }
}

/** The fault, by name and culprit, with the score just as it was before the bad message. */
async function expectFault(room: MemoryRoom, host: FriendSession, code: FaultCode, seat: Seat | null, before: SessionState) {
  await room.settle()
  const view = host.view
  expect(view.phase).toBe('fault')
  expect(view.fault).toMatchObject({ code, seat, seq: room.log.length })
  expect(host.shared.match).toEqual(before.match)
  expect(host.shared.bids).toEqual(before.bids)
  expect(host.shared.results).toEqual(before.results)
  // A fault is final: nothing after it is applied and the host sends nothing more.
  const length = room.log.length
  room.post('guest', { type: 'resign' })
  await room.settle()
  expect(host.shared.match).toEqual(before.match)
  expect(host.shared.outcome).toEqual(before.outcome)
  expect(room.log).toHaveLength(length + 1)
  expect(() => host.bid(1)).toThrow()
}

describe('a friend match that breaks the protocol', () => {
  it('plays honest rounds against the script', async () => {
    const { host, eve } = await hostAgainstScript()
    await eve.start()
    await eve.round(13, 1)
    await eve.round(1, 13)
    expect(host.view.match?.history.map((round) => [round.humanBid, round.botBid])).toEqual([
      [13, 1],
      [1, 13],
    ])
    expect(host.view.match?.round).toBe(3)
  })

  it('names a changed reveal', async () => {
    const { room, host, eve } = await hostAgainstScript()
    await eve.start()
    await eve.round(4, 4)
    host.bid(5)
    eve.commit(2, 3)
    await room.settle()
    const before = host.shared
    expect(host.view.phase).toBe('revealing')
    eve.reveal(2, 13) // the host's 5 is out; Eve claims a King instead of her sealed 3
    await expectFault(room, host, 'bad-reveal', 'guest', before)
    expect(host.view.match?.history).toHaveLength(1)
  })

  it('names a changed nonce as a changed reveal', async () => {
    const { room, host, eve } = await hostAgainstScript()
    await eve.start()
    host.bid(5)
    eve.commit(1, 3)
    await room.settle()
    const before = host.shared
    eve.reveal(1, 3, HALF)
    await expectFault(room, host, 'bad-reveal', 'guest', before)
  })

  it('names a copied commit: the hash binds the seat, so the copy cannot be opened', async () => {
    const { room, host, eve } = await hostAgainstScript()
    await eve.start()
    host.bid(8)
    await room.settle()
    room.post('guest', { type: 'commit', round: 1, hash: host.shared.commits.host })
    await room.settle()
    // The host reveals once both are sealed; Eve copies the reveal too.
    const reveal = room.log.at(-1)?.body as { bid: number; nonce: string }
    expect(reveal).toMatchObject({ type: 'reveal', bid: 8 })
    const before = host.shared
    eve.reveal(1, reveal.bid, reveal.nonce)
    await expectFault(room, host, 'bad-reveal', 'guest', before)
  })

  it('names a card the rival no longer holds, even with an honest commit', async () => {
    const { room, host, eve } = await hostAgainstScript()
    await eve.start()
    await eve.round(9, 3)
    host.bid(7)
    eve.commit(2, 3)
    await room.settle()
    const before = host.shared
    eve.reveal(2, 3)
    await expectFault(room, host, 'illegal-card', 'guest', before)
  })

  it('names a card outside the deck', async () => {
    const { room, host, eve } = await hostAgainstScript()
    host.setRules({ deckSize: 7, tieRule: 'carry', prizeOrder: 'hidden' })
    await room.settle()
    await eve.start()
    host.bid(7)
    eve.commit(1, 8)
    await room.settle()
    const before = host.shared
    eve.reveal(1, 8)
    await expectFault(room, host, 'illegal-card', 'guest', before)
  })

  it('names a reveal sent before the rival had sealed a bid', async () => {
    const { room, host, eve } = await hostAgainstScript()
    await eve.start()
    eve.commit(1, 6)
    await room.settle()
    const before = host.shared
    eve.reveal(1, 6)
    await expectFault(room, host, 'early-reveal', 'guest', before)
  })

  it('names a reveal with no commit of its own', async () => {
    const { room, host, eve } = await hostAgainstScript()
    await eve.start()
    host.bid(2)
    await room.settle()
    const before = host.shared
    eve.reveal(1, 6)
    await expectFault(room, host, 'early-reveal', 'guest', before)
  })

  it('names a commit for the wrong round', async () => {
    const { room, host, eve } = await hostAgainstScript()
    await eve.start()
    await eve.round(1, 2)
    const before = host.shared
    eve.commit(3, 6)
    await expectFault(room, host, 'wrong-round', 'guest', before)
  })

  it('names a reveal for the wrong round', async () => {
    const { room, host, eve } = await hostAgainstScript()
    await eve.start()
    host.bid(2)
    eve.commit(1, 6)
    await room.settle()
    const before = host.shared
    eve.reveal(2, 6)
    await expectFault(room, host, 'wrong-round', 'guest', before)
  })

  it('names a repeated commit', async () => {
    const { room, host, eve } = await hostAgainstScript()
    await eve.start()
    eve.commit(1, 6)
    await room.settle()
    const before = host.shared
    eve.commit(1, 7)
    await expectFault(room, host, 'repeated', 'guest', before)
  })

  it('names a repeated reveal', async () => {
    const { room, host, eve } = await hostAgainstScript()
    await eve.start()
    host.bid(2)
    await room.settle()
    eve.commit(1, 6)
    eve.reveal(1, 6) // lands before the host's reveal, so the round is still open
    await room.settle()
    // The host's own reveal followed Eve's into the log and closed the round.
    expect(host.view.match?.round).toBe(2)
    const replayed = replay(ROOM, room.log.slice(0, -1))
    expect(replayed.reveals.guest).toBe(6)
    const withRepeat = replay(ROOM, [...room.log.slice(0, -1), { seq: room.log.length, from: 'guest', body: { type: 'reveal', round: 1, bid: 6, nonce: NONCE } }])
    expect(withRepeat.fault).toMatchObject({ code: 'repeated', seat: 'guest' })
    expect(withRepeat.match).toEqual(replayed.match)
  })

  it('names a repeated hello', async () => {
    const { room, host } = await hostAgainstScript()
    const before = host.shared
    room.post('guest', { type: 'hello', version: PROTOCOL_VERSION, name: 'Eve' })
    await expectFault(room, host, 'repeated', 'guest', before)
  })

  it('names a repeated rematch request', async () => {
    const { room, host, guest } = await startPair({ deckSize: 7, tieRule: 'carry', prizeOrder: 'hidden' })
    await eachRound(room, host, guest, 7)
    host.rematch()
    await room.settle()
    const before = guest.shared
    room.post('host', { type: 'rematch' })
    await expectFault(room, guest, 'repeated', 'host', before)
  })

  it('names a protocol version mismatch', async () => {
    const { room, host } = await hostAgainstScript({ helloVersion: PROTOCOL_VERSION + 1 })
    await room.settle()
    expect(host.view.phase).toBe('fault')
    expect(host.view.fault).toMatchObject({ code: 'version', seat: null })
    expect(host.view.fault?.detail).toContain(`version ${PROTOCOL_VERSION + 1}`)
    // The host sends nothing at all to a client it can't understand, not even its hello.
    host.ready()
    await room.settle()
    expect(room.log.map((entry) => entry.from)).toEqual(['guest'])
  })

  it('names malformed and unknown messages without crashing', async () => {
    for (const body of ['garbage', null, 42, { type: 'shout' }, { type: 'commit', round: 1, hash: 'nope' }]) {
      const { room, host, eve } = await hostAgainstScript()
      await eve.start()
      const before = host.shared
      room.post('guest', body)
      await expectFault(room, host, 'malformed', 'guest', before)
    }
  })

  it('names a message from the wrong seat or at the wrong time', async () => {
    let setup = await hostAgainstScript()
    let before = setup.host.shared
    setup.room.post('guest', { type: 'rules', deckSize: 7, tieRule: 'carry', prizeOrder: 'hidden' })
    await expectFault(setup.room, setup.host, 'wrong-seat', 'guest', before)

    setup = await hostAgainstScript()
    before = setup.host.shared
    setup.room.post('guest', { type: 'ready', rules: 9 }) // no such rules
    await expectFault(setup.room, setup.host, 'out-of-turn', 'guest', before)

    setup = await hostAgainstScript()
    before = setup.host.shared
    setup.eve.commit(1, 5) // still in the lobby
    await expectFault(setup.room, setup.host, 'out-of-turn', 'guest', before)

    setup = await hostAgainstScript()
    before = setup.host.shared
    setup.room.post('guest', { type: 'seed-commit', hash: 'd'.repeat(64) }) // the host commits in game 0
    await expectFault(setup.room, setup.host, 'wrong-seat', 'guest', before)

    setup = await hostAgainstScript()
    await setup.eve.start()
    before = setup.host.shared
    setup.room.post('guest', { type: 'rematch' })
    await expectFault(setup.room, setup.host, 'out-of-turn', 'guest', before)
  })

  it('catches a host who cheats the guest the same way', async () => {
    const room = new MemoryRoom()
    const guest = friend(room, 'guest', 9)
    room.post('host', { type: 'hello', version: PROTOCOL_VERSION, name: 'Mal' })
    await room.settle()
    guest.ready()
    room.post('host', { type: 'ready', rules: 0 })
    room.post('host', { type: 'seed-commit', hash: seedCommitHash(GAME0, HALF) })
    await room.settle()
    room.post('host', { type: 'seed', half: HALF })
    await room.settle()
    expect(guest.view.phase).toBe('bidding')
    room.post('host', { type: 'commit', round: 1, hash: bidCommitHash(GAME0, 1, 'host', 2, NONCE) })
    guest.bid(10)
    await room.settle()
    const before = guest.shared
    room.post('host', { type: 'reveal', round: 1, bid: 11, nonce: NONCE })
    await expectFault(room, guest, 'bad-reveal', 'host', before)
  })

  it('names a seed half that does not match its commit, or comes too early', async () => {
    let room = new MemoryRoom()
    let guest = friend(room, 'guest', 9)
    room.post('host', { type: 'hello', version: PROTOCOL_VERSION, name: 'Mal' })
    await room.settle()
    guest.ready()
    room.post('host', { type: 'ready', rules: 0 })
    room.post('host', { type: 'seed-commit', hash: seedCommitHash(GAME0, HALF) })
    await room.settle()
    const before = guest.shared
    room.post('host', { type: 'seed', half: NONCE }) // a different half, picked after seeing the guest's
    await expectFault(room, guest, 'bad-seed', 'host', before)
    expect(guest.view.match).toBeNull()

    room = new MemoryRoom()
    guest = friend(room, 'guest', 9)
    room.post('host', { type: 'hello', version: PROTOCOL_VERSION, name: 'Mal' })
    await room.settle()
    room.post('guest', { type: 'ready', rules: 0 })
    room.post('host', { type: 'ready', rules: 0 })
    room.post('host', { type: 'seed-commit', hash: seedCommitHash(GAME0, HALF) })
    room.post('host', { type: 'seed', half: HALF }) // before the guest's half
    const early = replay(ROOM, room.log)
    expect(early.fault).toMatchObject({ code: 'out-of-turn', seat: 'host', seq: room.log.length })
    await room.settle() // the guest, being ready, sends its half all the same
    expect(guest.shared).toEqual(early)
    expect(guest.view.match).toBeNull()
  })

  it('names a gap in the log', () => {
    const state = replay(ROOM, [
      { seq: 1, from: 'host', body: { type: 'hello', version: PROTOCOL_VERSION, name: 'Ana' } },
      { seq: 3, from: 'guest', body: { type: 'hello', version: PROTOCOL_VERSION, name: 'Ben' } },
    ])
    expect(state.fault).toMatchObject({ code: 'gap', seat: null, seq: 3 })
    expect(replay(ROOM, [{ seq: 1, from: 'nobody' as Seat, body: { type: 'resign' } }]).fault).toMatchObject({ code: 'gap' })
  })
})

// ---------------------------------------------------------------------------
// The prizes (plan P7.7)

describe('the prizes of a hidden order', () => {
  type Reveal = { readonly type: string; readonly round: number; readonly nonce: string }

  it('are drawn from both seed halves, then from both nonces of each round', async () => {
    const { room, host, guest } = await startPair(SPRINT)
    await playMatch(room, host, guest, () => 'together')
    const { seedHalves, seed, results } = host.shared
    const nonce = (seat: Seat, round: number) =>
      room.log.filter((entry) => entry.from === seat).map((entry) => entry.body as Reveal).find((body) => body.type === 'reveal' && body.round === round)?.nonce as string
    const left = deckRanks(7)
    const expected: Rank[] = []
    for (let round = 0; round < 7; round += 1) {
      const secrets: [string, string] = round === 0 ? [seedHalves.host as string, seedHalves.guest as string] : [nonce('host', round), nonce('guest', round)]
      const prize = drawPrize(GAME0, round, ...secrets, left)
      left.splice(left.indexOf(prize), 1)
      expected.push(prize)
    }
    expect(results[0].prizes).toEqual(expected)
    expect([...expected].sort((a, b) => a - b)).toEqual(deckRanks(7))
    // The seed both browsers have had since round 1 says nothing about them.
    expect(expected).not.toEqual(shuffledPrizes(seed as number, 7))
  })

  it('can’t be known before both bids of the round are open', async () => {
    const { room, host, eve } = await hostAgainstScript()
    await eve.start()
    const first = host.view.match?.currentPrize as Rank
    const rest = deckRanks(13).filter((prize) => prize !== first)
    expect(host.view.match?.remainingPrizes).toEqual(rest)
    host.bid(9)
    await room.settle()
    const sealed = [...room.log]
    eve.commit(1, 4)
    await room.settle()
    const hostReveal = room.log.at(-1) as LogEntry
    expect(hostReveal).toMatchObject({ from: 'host', body: { type: 'reveal', round: 1, bid: 9 } })
    // One reveal is out, so its sender still sees only which prizes are left.
    expect(host.shared.match).toMatchObject({ currentPrize: first, remainingPrizes: rest, revealedPrizes: [first] })

    // The same match for everything the host has seen, bid and nonce included, up to the nonce Eve
    // has yet to open: every prize that is left can still come next.
    const next = new Set<Rank>()
    for (let index = 0; index < 200; index += 1) {
      const nonce = index.toString(16).padStart(32, '0')
      const log: LogEntry[] = [
        ...sealed,
        { seq: sealed.length + 1, from: 'guest', body: { type: 'commit', round: 1, hash: bidCommitHash(GAME0, 1, 'guest', 4, nonce) } },
        { ...hostReveal, seq: sealed.length + 2 },
      ]
      const before = replay(ROOM, log)
      expect(before.match).toEqual(host.shared.match)
      const after = replay(ROOM, [...log, { seq: sealed.length + 3, from: 'guest', body: { type: 'reveal', round: 1, bid: 4, nonce } }])
      expect(after.match?.round).toBe(2)
      next.add(after.match?.currentPrize as Rank)
    }
    expect([...next].sort((a, b) => a - b)).toEqual(rest)
  })

  it('are never listed in order in either player’s view', async () => {
    const { room, host, guest } = await startPair()
    while (host.view.phase === 'bidding') {
      for (const { view } of [host, guest]) {
        const left = view.match?.remainingPrizes ?? []
        expect(left).toEqual(deckRanks(13).filter((prize) => !view.match?.revealedPrizes.includes(prize)))
      }
      await eachRound(room, host, guest, 1)
    }
    expect(host.view.phase).toBe('finished')
  })

  it('leave an open order on the joint seed, face up from the start', async () => {
    const { host, guest } = await startPair({ ...SPRINT, prizeOrder: 'open' })
    const deal = startMatch(host.shared.seed as number, 7, 'carry', 'open')
    expect(host.view.match).toEqual(deal)
    expect(guest.view.match).toEqual(deal)
    expect([deal.currentPrize, ...deal.remainingPrizes]).toEqual(shuffledPrizes(host.shared.seed as number, 7))
  })
})

// ---------------------------------------------------------------------------
// Replays

describe('replaying a friend match', () => {
  it('gives the same state from the same log, every time and on both seats', async () => {
    const { room, host, guest } = await startPair({ deckSize: 7, tieRule: 'discard', prizeOrder: 'hidden' })
    await playMatch(room, host, guest, (round) => (round % 2 ? 'host-first' : 'guest-first'))
    host.rematch()
    guest.rematch()
    await room.settle()
    host.ready()
    guest.ready()
    await room.settle()
    await playMatch(room, host, guest, () => 'together')

    const wire: LogEntry[] = JSON.parse(JSON.stringify(room.log))
    const first = replay(ROOM, wire)
    const second = replay(ROOM, wire)
    expect(second).toEqual(first)
    expect(JSON.stringify(second)).toBe(JSON.stringify(first))
    expect(first).toEqual(host.shared)
    expect(first).toEqual(guest.shared)
    expect(host.log).toEqual(room.log)
    // Entries delivered twice (a reconnect) change nothing.
    expect(replay(ROOM, wire.flatMap((entry) => [entry, entry]))).toEqual(first)
    // Each prefix replays to the state the session passed through.
    const prefix = replay(ROOM, wire.slice(0, 20))
    expect(replay(ROOM, wire.slice(0, 20))).toEqual(prefix)
    expect(viewSession(first, 'guest')).toEqual(guest.view)
  })

  it('replays a fault to the same fault', async () => {
    const { room, host, eve } = await hostAgainstScript()
    await eve.start()
    host.bid(5)
    eve.commit(1, 3)
    await room.settle()
    eve.reveal(1, 4)
    await room.settle()
    expect(replay(ROOM, room.log)).toEqual(host.shared)
    expect(replay(ROOM, room.log)).toEqual(replay(ROOM, room.log))
  })

  it('a player who reconnects lands on the same state and resends nothing', async () => {
    const { room, host, guest } = await startPair({ deckSize: 7, tieRule: 'carry', prizeOrder: 'open' })
    host.bid(7)
    guest.bid(1)
    await room.settle()
    const length = room.log.length
    guest.close()
    const back = friend(room, 'guest', 22)
    await room.settle()
    expect(back.shared).toEqual(host.shared)
    expect(back.view.phase).toBe('bidding')
    expect(room.log).toHaveLength(length)
  })

  it('a player who reloads after sealing a bid reveals it from the saved secrets', async () => {
    const { room, host, guest } = await startPair({ deckSize: 7, tieRule: 'carry', prizeOrder: 'hidden' })
    guest.bid(4)
    await room.settle()
    const saved = guest.secrets
    expect(saved.bid).toMatchObject({ game: 0, round: 1, bid: 4 })
    guest.close()
    host.bid(6)
    await room.settle()
    expect(host.view.phase).toBe('revealing')

    const lost = new FriendSession({ room: ROOM, seat: 'guest', name: 'Ben', transport: room.connect('guest'), random: seededBytes(3) })
    await room.settle()
    expect(lost.view).toMatchObject({ phase: 'revealing', myBid: null, lostSecret: true })
    lost.close()

    const back = new FriendSession({ room: ROOM, seat: 'guest', name: 'Ben', transport: room.connect('guest'), secrets: saved, random: seededBytes(3) })
    await room.settle()
    expect(back.view.lostSecret).toBe(false)
    expect(back.view.phase).toBe('bidding')
    expect(back.view.match?.history[0]).toMatchObject({ humanBid: 4, botBid: 6 })
    expect(host.shared).toEqual(back.shared)
  })
})

type Sent = { readonly type: string }
const typesOf = (room: MemoryRoom, from: Seat) => room.log.filter((entry) => entry.from === from).map((entry) => (entry.body as Sent).type)

/** Loses every message `lose` picks, as a page does that closes before they are out. */
function losing(transport: RoomTransport, lose: (message: Sent) => boolean): RoomTransport {
  return {
    seat: transport.seat,
    ready: transport.ready,
    send: (body) => { if (!lose(body as Sent)) transport.send(body) },
    onMessage: (handler) => transport.onMessage(handler),
    onPresence: (handler) => transport.onPresence(handler),
    close: () => transport.close(),
  }
}

describe('a reload in the middle of a round', () => {
  for (const seat of ['host', 'guest'] as const) {
    const other = seat === 'host' ? 'guest' : 'host'

    /** Two players in round 2 of a 7-card match. `reload` replaces the first with a page that knows only what it saved. */
    async function table() {
      const { room, host, guest } = await startPair(SPRINT)
      await eachRound(room, host, guest, 1)
      const [first, rival] = seat === 'host' ? [host, guest] : [guest, host]
      const seats = {
        room,
        rival,
        me: first,
        saved: first.secrets,
        /** `lose`: what this page never gets out before it closes in turn. */
        async reload(lose: (message: Sent) => boolean = () => false) {
          seats.me.close()
          const secrets = JSON.parse(JSON.stringify(seats.saved)) as FriendSession['secrets']
          seats.me = new FriendSession({ room: ROOM, seat, name: 'Me', transport: losing(room.connect(seat), lose), secrets, random: seededBytes(77) })
          seats.me.subscribe(() => { seats.saved = seats.me.secrets })
          await room.settle()
        },
      }
      await seats.reload()
      return seats
    }

    /** Both play on to the end, and nobody notices that anything happened. */
    async function playOn({ room, me, rival }: Awaited<ReturnType<typeof table>>) {
      for (let turn = 0; turn < 7 && me.view.phase !== 'finished'; turn += 1) {
        for (const player of [me, rival]) if (player.view.phase === 'bidding' && player.lockedBid === null) player.bid(player.view.match?.remainingHumanBids[0] as Rank)
        await room.settle()
      }
      expect(me.view.phase).toBe('finished')
      expect(me.shared).toEqual(rival.shared)
      expect(me.shared.fault).toBeNull()
      expectMirrored(...(seat === 'host' ? [me, rival] as const : [rival, me] as const))
      for (const each of ['host', 'guest'] as const) {
        const types = typesOf(room, each)
        expect(types.filter((type) => type === 'hello')).toHaveLength(1)
        expect(types.filter((type) => type === 'commit')).toHaveLength(7)
        expect(types.filter((type) => type === 'reveal')).toHaveLength(7)
      }
    }

    describe(`by the ${seat}`, () => {
      it('before the bid', async () => {
        const seats = await table()
        await seats.reload()
        expect(seats.me.view).toMatchObject({ phase: 'bidding', myBid: null, rivalSealed: false })
        expect(seats.me.view.match?.round).toBe(2)
        await playOn(seats)
      })

      it('after the bid was saved, but before it was sent', async () => {
        const seats = await table()
        await seats.reload(({ type }) => type === 'commit')
        seats.me.bid(5)
        await seats.room.settle()
        expect(seats.rival.view.rivalSealed).toBe(false)
        await seats.reload()
        // It is still the same bid, and it goes out now.
        expect(seats.me.lockedBid).toBe(5)
        expect(seats.me.view).toMatchObject({ phase: 'waiting', myBid: 5 })
        expect(() => seats.me.bid(6)).toThrow()
        expect(seats.rival.view.rivalSealed).toBe(true)
        await playOn(seats)
        expect(seats.me.view.match?.history[1].humanBid).toBe(5)
      })

      it('after the bid', async () => {
        const seats = await table()
        seats.me.bid(5)
        await seats.room.settle()
        await seats.reload()
        expect(seats.me.view).toMatchObject({ phase: 'waiting', myBid: 5, lostSecret: false })
        expect(seats.me.lockedBid).toBe(5)
        await playOn(seats)
        expect(seats.me.view.match?.history[1].humanBid).toBe(5)
      })

      it('after both bids, before its own reveal', async () => {
        const seats = await table()
        await seats.reload(({ type }) => type === 'reveal')
        seats.me.bid(5)
        seats.rival.bid(7)
        await seats.room.settle()
        expect(seats.me.view.phase).toBe('revealing')
        await seats.reload()
        expect(seats.me.view.match?.history[1]).toMatchObject({ humanBid: 5, botBid: 7 })
        await playOn(seats)
      })

      it('while the friend, who bid second, is gone too', async () => {
        const seats = await table()
        seats.me.bid(5)
        await seats.room.settle()
        const { secrets } = seats.rival
        seats.rival.close()
        await seats.reload()
        seats.rival = new FriendSession({ room: ROOM, seat: other, name: 'Rival', transport: seats.room.connect(other), secrets, random: seededBytes(78) })
        await seats.room.settle()
        expect(seats.rival.view).toMatchObject({ phase: 'bidding', rivalSealed: true })
        await playOn(seats)
      })

      it('after its reveal, before the friend’s', async () => {
        const seats = await table()
        // The friend's page closes with its reveal still unsent.
        seats.rival.close()
        const rival = new FriendSession({ room: ROOM, seat: other, name: 'Rival', transport: losing(seats.room.connect(other), ({ type }) => type === 'reveal'), secrets: seats.rival.secrets, random: seededBytes(78) })
        await seats.room.settle()
        seats.me.bid(5)
        rival.bid(7)
        await seats.room.settle()
        await seats.reload()
        expect(seats.me.view).toMatchObject({ phase: 'revealing', myBid: 5, lostSecret: false })
        rival.close()
        seats.rival = new FriendSession({ room: ROOM, seat: other, name: 'Rival', transport: seats.room.connect(other), secrets: rival.secrets, random: seededBytes(79) })
        await seats.room.settle()
        expect(seats.me.view.match?.history[1]).toMatchObject({ humanBid: 5, botBid: 7 })
        await playOn(seats)
      })

      it('after the round', async () => {
        const seats = await table()
        seats.me.bid(5)
        seats.rival.bid(7)
        await seats.room.settle()
        await seats.reload()
        // The old bid is still saved, and must not count for this round.
        expect(seats.me.view).toMatchObject({ phase: 'bidding', myBid: null })
        expect(seats.me.lockedBid).toBeNull()
        await playOn(seats)
      })
    })
  }

  it('ignores a saved bid for a card the player doesn’t hold', async () => {
    const { room, host, guest } = await startPair(SPRINT)
    await eachRound(room, host, guest, 1)
    guest.close()
    const back = new FriendSession({ room: ROOM, seat: 'guest', name: 'Ben', transport: room.connect('guest'), secrets: { seed: null, bid: { game: 0, round: 2, bid: 1, nonce: NONCE } } })
    await room.settle()
    expect(back.lockedBid).toBeNull()
    back.bid(4)
    host.bid(4)
    await room.settle()
    expect(host.view.match?.history).toHaveLength(2)
  })

  it('goes on with a deal that was under way', async () => {
    const room = new MemoryRoom()
    const host = new FriendSession({ room: ROOM, seat: 'host', name: 'Ana', transport: losing(room.connect('host'), ({ type }) => type === 'seed'), random: seededBytes(11) })
    const guest = friend(room, 'guest', 22)
    await room.settle()
    host.ready()
    guest.ready()
    await room.settle()
    expect(guest.view.phase).toBe('lobby')
    host.close()
    const back = new FriendSession({ room: ROOM, seat: 'host', name: 'Ana', transport: room.connect('host'), secrets: host.secrets, random: seededBytes(12) })
    await room.settle()
    expect(back.view.phase).toBe('bidding')
    expect(guest.shared).toEqual(back.shared)
  })
})

describe('a room whose log is filling up', () => {
  /** The entries a room has when its first match, of 13 cards, is over. */
  async function playedOut(limit?: number) {
    const room = new MemoryRoom(limit)
    const host = friend(room, 'host', 11)
    const guest = friend(room, 'guest', 22)
    await room.settle()
    host.ready()
    guest.ready()
    await room.settle()
    await eachRound(room, host, guest, 13)
    expect(host.view.phase).toBe('finished')
    return { room, host, guest }
  }

  it('has space for a rematch only while a whole match still fits', async () => {
    const { room, host } = await playedOut()
    const entries = room.log.length
    // Its two hellos aside, the first match is as long as any other but for the two requests.
    expect(entries).toBeLessThan(MATCH_ENTRIES)
    expect(host.hasRoom).toBe(true)
    expect((await playedOut(entries + MATCH_ENTRIES)).host.hasRoom).toBe(true)
    expect((await playedOut(entries + MATCH_ENTRIES - 1)).host.hasRoom).toBe(false)
  })

  it('lets the second player accept a rematch whose request took the last spare entry', async () => {
    const { room } = await playedOut()
    const { room: full, host, guest } = await playedOut(room.log.length + MATCH_ENTRIES)
    host.rematch()
    await full.settle()
    expect(guest.hasRoom).toBe(true)
    guest.rematch()
    await full.settle()
    expect(guest.view).toMatchObject({ phase: 'lobby', game: 1 })
  })
})

describe('claiming the win from a player who has gone', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }))
  afterEach(() => void vi.useRealTimers())
  const pass = (ms: number) => vi.setSystemTime(Date.now() + ms)
  const back = (room: MemoryRoom, gone: FriendSession) =>
    new FriendSession({ room: ROOM, seat: 'guest', name: 'Ben', transport: room.connect('guest'), secrets: gone.secrets, random: seededBytes(23) })

  it('ends the match, and whatever the player sends when they are back changes nothing', async () => {
    const { room, host, guest } = await startPair(SPRINT)
    await eachRound(room, host, guest, 2)
    guest.close()
    pass(CLAIM_AFTER_MS)
    host.claim()
    room.post('guest', { type: 'commit', round: 3, hash: 'c'.repeat(64) }) // crosses the claim
    room.post('guest', { type: 'claim' })
    await room.settle()
    expect(host.view.outcome).toEqual({ result: 'win', by: 'claim' })
    const returned = back(room, guest)
    await room.settle()
    expect(returned.view.outcome).toEqual({ result: 'loss', by: 'claim' })
    expect(returned.shared).toEqual(host.shared)
    expect(host.shared.results).toEqual([expect.objectContaining({ outcome: { winner: 'host', by: 'claim' } })])
    expect(() => host.claim()).toThrow()
    host.rematch()
    returned.rematch()
    await room.settle()
    expect(host.view.phase).toBe('lobby')
  })

  it('comes to nothing for either player while the other is there', async () => {
    const { room, host, guest } = await startPair(SPRINT)
    pass(10 * CLAIM_AFTER_MS)
    host.claim()
    guest.claim()
    // A modified browser can put what it likes in the message; only the room's own stamp counts.
    room.post('host', { type: 'claim', away: 10 * CLAIM_AFTER_MS })
    await room.settle()
    for (const player of [host, guest]) expect(player.view).toMatchObject({ phase: 'bidding', outcome: null, fault: null })
    expect(guest.shared).toEqual(host.shared)
    await eachRound(room, host, guest, 7)
    expect(host.view.outcome?.by).toBe('score')
  })

  it('comes to nothing too early or once the player is back, and can be made again', async () => {
    const { room, host, guest } = await startPair(SPRINT)
    guest.close()
    pass(CLAIM_PROOF_MS - 1000)
    host.claim()
    await room.settle()
    expect(host.view).toMatchObject({ phase: 'bidding', outcome: null, fault: null })

    const returned = back(room, guest)
    pass(CLAIM_AFTER_MS)
    host.claim()
    await room.settle()
    expect(host.view).toMatchObject({ phase: 'bidding', outcome: null })

    returned.close()
    pass(CLAIM_AFTER_MS)
    host.claim()
    await room.settle()
    expect(host.view.outcome).toEqual({ result: 'win', by: 'claim' })
  })

  it('needs the room’s word: an entry without the stamp proves nothing', async () => {
    const { room } = await startPair(SPRINT)
    const claim: LogEntry = { seq: room.log.length + 1, from: 'host', body: { type: 'claim' } }
    const after = (away?: unknown) => replay(ROOM, [...room.log, { ...claim, ...(away === undefined ? {} : { away: away as number }) }]).outcome
    expect(after()).toBeNull()
    for (const away of [0, CLAIM_PROOF_MS - 1, null, Number.NaN, 'long']) expect(after(away)).toBeNull()
    expect(after(CLAIM_PROOF_MS)).toEqual({ winner: 'host', by: 'claim' })
  })

  it('is a fault outside a match', async () => {
    const early = new MemoryRoom()
    const host = friend(early, 'host', 11)
    friend(early, 'guest', 22)
    await early.settle()
    early.post('guest', { type: 'claim' })
    await early.settle()
    expect(host.view.fault).toMatchObject({ code: 'out-of-turn', seat: 'guest' })
  })
})

describe('finishing a decided match', () => {
  /** The host bids one above the guest's lowest card until the result is decided. */
  async function decide(room: MemoryRoom, host: FriendSession, guest: FriendSession) {
    for (;;) {
      try {
        host.finish()
        return
      } catch (error) {
        expect(String(error)).toMatch(/still open/)
      }
      const low = guest.view.match?.remainingHumanBids[0] as Rank
      host.bid(host.view.match?.remainingHumanBids.find((card) => card > low) as Rank)
      guest.bid(low)
      await room.settle()
    }
  }

  it('plays one side lowest first while the other keeps choosing', async () => {
    const { room, host, guest } = await startPair(SPRINT)
    expect(() => host.finish()).toThrow(/still open/)
    await decide(room, host, guest)
    const from = host.view.match?.history.length ?? 0
    const hand = [...(host.view.match?.remainingHumanBids ?? [])]
    expect(host.finishing).toBe(true)
    expect(host.lockedBid).toBe(hand[0])
    await room.settle()
    while (guest.view.phase === 'bidding') {
      expect(guest.view.rivalSealed).toBe(true)
      guest.bid(guest.view.match?.remainingHumanBids.at(-1) as Rank)
      await room.settle()
    }
    expect(host.view.phase).toBe('finished')
    expect(host.view.outcome?.result).toBe('win')
    expect(host.view.match?.history.slice(from).map((round) => round.humanBid)).toEqual(hand)
    expectMirrored(host, guest)
    expect(host.shared.fault).toBeNull()
  })

  it('runs to the end by itself when both sides finish', async () => {
    const { room, host, guest } = await startPair(SPRINT)
    await decide(room, host, guest)
    guest.finish()
    for (let pass = 0; pass < 10; pass += 1) await room.settle()
    expect(host.view.phase).toBe('finished')
    expect(host.view.match?.history).toHaveLength(7)
    expectMirrored(host, guest)
  })

  it('leaves a bid that is already sealed alone', async () => {
    const { room, host, guest } = await startPair(SPRINT)
    expect(host.lockedBid).toBeNull()
    host.bid(4)
    expect(host.lockedBid).toBe(4)
    await room.settle()
    guest.bid(2)
    await room.settle()
    expect(host.lockedBid).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Two tabs: the BroadcastChannel transport

/** Channels that pass messages between tabs in order, to every member but the sender, like `BroadcastChannel`. */
function channelHub(): ChannelFactory {
  const rooms = new Map<string, Set<{ onmessage: ((event: MessageEvent) => void) | null }>>()
  return (name) => {
    const members = rooms.get(name) ?? new Set()
    rooms.set(name, members)
    const channel = {
      onmessage: null as ((event: MessageEvent) => void) | null,
      postMessage(message: unknown) {
        const data = JSON.parse(JSON.stringify(message))
        for (const member of members) {
          if (member !== channel) setImmediate(() => member.onmessage?.({ data } as MessageEvent))
        }
      },
      close() {
        members.delete(channel)
      },
    }
    members.add(channel)
    return channel
  }
}

async function ticks(count = 30) {
  for (let index = 0; index < count; index += 1) await nextTask()
}

async function playOverTabs(connect: (seat: Seat, since?: number) => RoomTransport, wait: () => Promise<void>) {
  // The guest's tab opens first: its hello waits in the outbox until the host's tab appears.
  const guest = new FriendSession({ room: ROOM, seat: 'guest', name: 'Ben', transport: connect('guest'), random: seededBytes(2) })
  await wait()
  const host = new FriendSession({ room: ROOM, seat: 'host', name: 'Ana', transport: connect('host'), random: seededBytes(1) })
  await wait()
  expect(host.view.rival?.name).toBe('Ben')
  expect(guest.view.rival?.name).toBe('Ana')
  host.setRules({ deckSize: 7, tieRule: 'carry', prizeOrder: 'hidden' })
  await wait()
  host.ready()
  guest.ready()
  await wait()
  const pickHost = picker(7)
  const pickGuest = picker(8)
  while (host.view.phase === 'bidding') {
    host.bid(pickHost(host))
    guest.bid(pickGuest(guest))
    await wait()
    expectMirrored(host, guest)
  }
  expect(host.view.phase).toBe('finished')
  expect(guest.shared).toEqual(host.shared)
  expect(guest.shared.results).toHaveLength(1)

  // The guest's tab reconnects and replays the host's log.
  const length = host.log.length
  guest.close()
  const back = new FriendSession({ room: ROOM, seat: 'guest', name: 'Ben', transport: connect('guest'), random: seededBytes(2) })
  await wait()
  expect(back.shared).toEqual(host.shared)
  expect(host.log).toHaveLength(length)
  host.close()
  back.close()
}

describe('two tabs over BroadcastChannel', () => {
  it('play a 7-card match through the host tab’s log', async () => {
    const hub = channelHub()
    await playOverTabs((seat, since) => connectBroadcast(ROOM, seat, since, hub), () => ticks())
  })

  it('delivers each entry once and in order, and settles `ready` after the backlog', async () => {
    const hub = channelHub()
    const host = connectBroadcast(ROOM, 'host', 0, hub)
    for (let index = 0; index < 5; index += 1) host.send({ n: index })
    const guest = connectBroadcast(ROOM, 'guest', 2, hub)
    const seen: number[] = []
    guest.onMessage((entry) => seen.push(entry.seq))
    let ready = false
    void guest.ready.then(() => {
      ready = true
      expect(seen).toEqual([3, 4, 5])
    })
    await ticks()
    expect(ready).toBe(true)
    guest.send({ n: 'from the guest' })
    await ticks()
    expect(seen).toEqual([3, 4, 5, 6])
    const presence: boolean[] = []
    host.onPresence((event) => presence.push(event.online))
    guest.close()
    await ticks()
    expect(presence).toEqual([false])
    host.close()
  })

  it.skipIf(typeof BroadcastChannel === 'undefined')('play over the real BroadcastChannel', async () => {
    const room = `${ROOM}-${Date.now()}`
    await playOverTabs((seat, since) => connectBroadcast(room, seat, since), () => ticks(40))
  })
})
