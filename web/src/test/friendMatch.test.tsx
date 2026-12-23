// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { FriendMatch } from '../components/FriendMatch'
import { DEFAULT_SETTINGS, type Settings } from '../game/storage'
import type { ReviewBid } from '../components/FriendRecap'
import type { Rank } from '../game/engine'
import type { GameResult } from '../net/session'
import { FriendSession } from '../net/friendSession'
import { STANDARD_RULES, type MatchRules, type Seat } from '../net/protocol'
import { SeatProblem } from '../net/localRoom'
import { MemoryRoom, type RoomEnd } from '../net/transport'

const ROOM = 'TESTRM'
const FAST: Settings = { ...DEFAULT_SETTINGS, revealSpeed: 'fast', tapToPlay: false }

const SPRINT: MatchRules = { ...STANDARD_RULES, deckSize: 7 }

/** A coach to whom every hand's highest card is worth 60% and its lowest 20%, whatever the rival does. */
const reviewBid = vi.fn<ReviewBid>(async (_rules, { own, rival }, bid) => {
  const worth = (card: Rank) => 0.2 + (0.4 * own.indexOf(card)) / Math.max(1, own.length - 1)
  const better = own[own.length - 1] as Rank
  const pair = { better: worth(better), bid: worth(bid) }
  return { source: 'network', better, perfect: pair, expected: pair, reply: better, replyChance: 0.6, rivalCards: rival as Rank[], rivalMix: rival.map(() => 1 / rival.length), guess: better, follows: 0, evidence: { rival: [], player: [] } }
})
const onFinished = vi.fn<(room: string, seat: Seat, friend: string, result: GameResult) => void>()
beforeEach(() => { reviewBid.mockClear(); onFinished.mockClear() })

/** The player at the screen, in either seat of an in-memory room. `end` closes the room under them. */
function openLobby(seat: Seat = 'host', room = new MemoryRoom(), rules = SPRINT, settings: Settings = FAST) {
  const onExit = vi.fn()
  let end: (reason: RoomEnd) => void = () => {}
  const ended = new Promise<RoomEnd>((resolve) => { end = resolve })
  const takeSeat = async () => ({ room: ROOM, seat, transport: Object.assign(room.connect(seat), { ended }), release: () => {} })
  const { unmount } = render(<FriendMatch link={{ name: seat === 'host' ? 'Ana' : 'Ben', rules, room: ROOM }} takeSeat={takeSeat} settings={settings} onSettingsChange={() => {}} onRulesClosed={() => {}} onExit={onExit} reviewBid={reviewBid} onFinished={onFinished} />)
  return { room, onExit, unmount, end: (reason: RoomEnd) => act(async () => { end(reason); await room.settle() }) }
}

/** The player is the host at the screen; the friend is a bare session on the same in-memory room. Both press Ready. */
async function sitDown(limit?: number, settings: Settings = FAST) {
  const { room, onExit, end } = openLobby('host', new MemoryRoom(limit), SPRINT, settings)
  await settle(room)
  expect(screen.getByRole('heading', { name: 'One seat is free.' })).toBeInTheDocument()
  const friend = new FriendSession({ room: ROOM, seat: 'guest', name: 'Ben', transport: room.connect('guest') })
  await settle(room)
  friend.ready()
  await press(room, 'Ready')
  return { room, friend, onExit, end }
}

const settle = (room: MemoryRoom) => act(async () => room.settle())
async function press(room: MemoryRoom, name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }))
  await settle(room)
}
const status = () => document.querySelector('.bid-reveal')
const table = () => screen.getByRole('region', { name: 'Game table' })
const sealed = (side: 'human' | 'bot') => document.querySelector(`.bid-slot.${side} .sealed-card`)?.classList.contains('down') ?? false

async function bid(room: MemoryRoom, card: string) {
  fireEvent.click(screen.getByRole('button', { name: `Bid ${card} of spades` }))
  fireEvent.click(screen.getByRole('button', { name: /^Play / }))
  await settle(room)
}

/** Taps through both beats of the reveal. */
async function skipReveal(room: MemoryRoom) {
  expect(table()).toHaveClass('is-revealing')
  for (let beat = 0; beat < 2; beat += 1) {
    fireEvent.click(table())
    await settle(room)
  }
  expect(document.querySelector('.is-revealing')).toBeNull()
}

describe('the table against a friend', () => {
  it('shows neither player a helper or the cards played, whatever their settings say', async () => {
    const { room, friend } = await sitDown(undefined, { ...FAST, helpers: true })
    act(() => friend.bid(6))
    await bid(room, '2')
    await skipReveal(room)
    expect(table()).not.toHaveTextContent('still to come')
    expect(screen.queryByRole('img', { name: /remaining cards/ })).toBeNull()
    expect(screen.queryByRole('list', { name: 'Prize cards' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Ledger/ })).toBeNull()
    expect(screen.queryByRole('complementary', { name: 'Ledger' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(screen.getByRole('dialog', { name: 'Settings' })).toHaveTextContent('Not available against a friend')
  })

  it('locks my bid face down, waits for the friend by name, then reveals both', async () => {
    const { room, friend } = await sitDown()
    expect(document.querySelector('.rival-name')).toHaveTextContent('Ben')
    expect(screen.queryByRole('button', { name: 'Hint' })).toBeNull()
    expect(status()).toHaveTextContent('Choose a card')

    await bid(room, '5')
    expect(status()).toHaveTextContent('Waiting for Ben')
    expect(sealed('human')).toBe(true)
    expect(sealed('bot')).toBe(false)
    expect(screen.getByText('5 is locked in')).toBeInTheDocument()
    for (const card of within(document.querySelector('.human-hand') as HTMLElement).getAllByRole('button')) expect(card).toBeDisabled()

    act(() => friend.bid(3))
    await settle(room)
    expect(table()).toHaveClass('is-revealing')
    expect(status()).toHaveTextContent('You 5 · Ben 3')
    await skipReveal(room)
    expect(status()).toHaveTextContent('Last round: you 5, Ben 3.')
  })

  it('says when the friend has bid first, without saying what', async () => {
    const { room, friend } = await sitDown()
    act(() => friend.bid(6))
    await settle(room)
    expect(status()).toHaveTextContent('Ben has bid. Choose your card.')
    expect(sealed('bot')).toBe(true)
    expect(document.querySelector('.duel')).not.toHaveTextContent('6 of clubs')
    await bid(room, '2')
    expect(status()).toHaveTextContent('You 2 · Ben 6')
  })

  it('holds the friend’s next bid back until my reveal is over', async () => {
    const { room, friend } = await sitDown()
    await bid(room, '5')
    act(() => friend.bid(3))
    await settle(room)
    act(() => friend.bid(7))
    await settle(room)
    expect(table()).toHaveClass('is-revealing')
    expect(status()).not.toHaveTextContent('has bid')
    await skipReveal(room)
    expect(status()).toHaveTextContent('Ben has bid')
  })

  it('asks before resigning, and then the friend wins', async () => {
    const { room, friend, onExit } = await sitDown()
    fireEvent.click(screen.getByRole('button', { name: 'Resign' }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep playing' }))
    await settle(room)
    expect(friend.view.phase).toBe('bidding')
    // The home button asks the same question.
    fireEvent.click(screen.getByRole('button', { name: 'Return to home' }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Resign' }))
    await settle(room)
    expect(friend.view.outcome).toEqual({ result: 'win', by: 'resign' })
    expect(screen.getByRole('heading', { name: 'Ben takes it.' })).toBeInTheDocument()
    expect(screen.getByText('You resigned in round 1.')).toBeInTheDocument()
    expect(onExit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }))
    expect(onExit).toHaveBeenCalledOnce()
  })

  it('finishes with my lowest cards while the friend keeps choosing', async () => {
    const { room, friend } = await sitDown()
    // The friend bids one above each of my cards, so it has clinched long before the end.
    let rounds = 0
    while (!screen.queryByRole('button', { name: /^Finish now/ })) {
      const mine = friend.view.match?.remainingBotBids ?? []
      const theirs = friend.view.match?.remainingHumanBids ?? []
      const low = mine[0]
      const winning = theirs.find((card) => card > low) as Rank
      await bid(room, low === 1 ? 'A' : String(low))
      act(() => friend.bid(winning))
      await settle(room)
      await skipReveal(room)
      rounds += 1
      expect(rounds).toBeLessThan(7)
    }
    const hand = [...(friend.view.match?.remainingBotBids ?? [])]
    fireEvent.click(screen.getByRole('button', { name: /^Finish now/ }))
    await settle(room)
    expect(status()).toHaveTextContent('Playing your lowest cards. Waiting for Ben')
    expect(friend.view.phase).toBe('bidding')
    while (friend.view.phase === 'bidding') {
      act(() => friend.bid(Math.max(...(friend.view.match?.remainingHumanBids ?? [])) as Rank))
      await settle(room)
      expect(document.querySelector('.is-revealing')).toBeNull()
    }
    expect(friend.view.match?.history.slice(rounds).map((round) => round.botBid)).toEqual(hand)
    expect(screen.getByRole('heading', { name: 'Ben takes it.' })).toBeInTheDocument()
    const match = friend.view.match
    expect(document.querySelector('.final-score')).toHaveTextContent(`You${match?.botScore}–Ben${match?.humanScore}`)
  })

  it('stops without a winner when the friend breaks the rules', async () => {
    const { room } = await sitDown()
    act(() => void room.post('guest', { type: 'commit', round: 4, hash: 'a'.repeat(64) }))
    await settle(room)
    expect(screen.getByRole('heading', { name: 'The match stopped.' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Nobody wins or loses')
  })

  it('says when both seats are taken', async () => {
    render(<FriendMatch link={{ name: null, rules: STANDARD_RULES }} takeSeat={async () => null} settings={FAST} onSettingsChange={() => {}} onRulesClosed={() => {}} onExit={() => {}} reviewBid={reviewBid} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('already sitting')
  })
})

const seats = () => [...document.querySelectorAll('.lobby-seat')].map((seat) => seat.textContent)
const option = (name: RegExp) => screen.getByRole('button', { name })

describe('the lobby', () => {
  it('invites a friend, then waits for both to be ready', async () => {
    const { room } = openLobby()
    await settle(room)
    expect(document.querySelector('.room-code')).toHaveTextContent(ROOM)
    expect(screen.getByRole('textbox', { name: 'Room link' })).toHaveValue(`${window.location.origin}/?room=${ROOM}`)
    expect(screen.queryByRole('button', { name: 'Ready' })).toBeNull()

    const friend = new FriendSession({ room: ROOM, seat: 'guest', name: 'Ben', transport: room.connect('guest') })
    await settle(room)
    expect(screen.getByRole('heading', { name: 'Ben is here.' })).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Room link' })).toBeNull()
    expect(friend.view).toMatchObject({ rules: SPRINT, ready: { me: false, rival: false } })

    await press(room, 'Ready')
    expect(screen.getByText('You’re ready. Waiting for Ben.')).toBeInTheDocument()
    expect(seats()).toEqual(['AnaYou · Ready', 'BenGuest · Not ready'])
    expect(friend.view).toMatchObject({ phase: 'lobby', ready: { me: false, rival: true } })
    friend.ready()
    await settle(room)
    expect(table()).toBeInTheDocument()
  })

  it('takes two quick picks together, and drops a “Ready” given before them', async () => {
    const { room } = openLobby()
    await settle(room)
    const friend = new FriendSession({ room: ROOM, seat: 'guest', name: 'Ben', transport: room.connect('guest') })
    await settle(room)
    await press(room, 'Ready')
    // The second pick comes before the first is back from the room.
    fireEvent.click(option(/^Quick/))
    expect(option(/^Quick/)).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(option(/^Open order/))
    await settle(room)
    expect(friend.view).toMatchObject({ rules: { deckSize: 9, tieRule: 'carry', prizeOrder: 'open' }, ready: { me: false, rival: false } })
    expect(screen.getByText(/You changed the rules/)).toBeInTheDocument()
    // Picking what is picked already sends nothing.
    const length = room.log.length
    await press(room, /^Quick/)
    expect(room.log).toHaveLength(length)
    friend.ready()
    await settle(room)
    expect(screen.getByText('Ben is ready.')).toBeInTheDocument()
    await press(room, 'Ready')
    expect(friend.view.match).toMatchObject({ deckSize: 9, prizeOrder: 'open' })
  })

  it('shows a guest the host’s rules as they change, without letting them pick', async () => {
    const room = new MemoryRoom()
    const host = new FriendSession({ room: ROOM, seat: 'host', name: 'Ana', transport: room.connect('host') })
    await settle(room)
    host.setRules(SPRINT)
    openLobby('guest', room)
    await settle(room)
    expect(screen.getByRole('heading', { name: 'Ana is hosting.' })).toBeInTheDocument()
    const rules = screen.getByRole('region', { name: 'Rules' })
    expect(rules).toHaveTextContent('Sprint 7 cards · 28 points')
    expect(within(rules).queryByRole('button')).toBeNull()
    await press(room, 'Ready')
    host.setRules({ ...SPRINT, tieRule: 'discard' })
    await settle(room)
    expect(rules).toHaveTextContent('Ties discard')
    expect(screen.getByText('Ana changed the rules. Press Ready again if you’re happy with them.')).toBeInTheDocument()
    host.ready()
    await settle(room)
    expect(host.view.phase).toBe('lobby')
    await press(room, 'Ready')
    expect(host.view.match).toMatchObject({ deckSize: 7, tieRule: 'discard' })
    expect(table()).toBeInTheDocument()
  })

  it('says when the friend’s connection is gone, and when it is back', async () => {
    const { room } = openLobby()
    await settle(room)
    const friend = new FriendSession({ room: ROOM, seat: 'guest', name: 'Ben', transport: room.connect('guest') })
    await settle(room)
    act(() => friend.close())
    expect(screen.getByText('Ben isn’t connected right now.')).toBeInTheDocument()
    act(() => void room.connect('guest'))
    expect(screen.queryByText('Ben isn’t connected right now.')).toBeNull()
  })

  it('keeps the room’s rules when the host leaves and comes back', async () => {
    const { room, unmount } = openLobby()
    await settle(room)
    await press(room, /^Quick/)
    unmount()
    const length = room.log.length
    openLobby('host', room)
    await settle(room)
    expect(option(/^Quick/)).toHaveAttribute('aria-pressed', 'true')
    expect(room.log).toHaveLength(length)
  })
})

describe('a room that ends under the players', () => {
  it('says when the seat was opened elsewhere', async () => {
    const { room, end } = openLobby()
    await settle(room)
    await end('replaced')
    expect(screen.getByRole('heading', { name: 'You’re playing somewhere else.' })).toBeInTheDocument()
  })
})

describe('a player who drops out', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }))
  afterEach(() => void vi.useRealTimers())
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const notice = () => screen.queryByRole('complementary', { name: 'Connection' })
  const card = (name: string) => screen.getByRole('button', { name: `Bid ${name} of spades` })

  it('says nothing about a friend who is back in a second', async () => {
    const { room, friend } = await sitDown()
    act(() => friend.close())
    await pass(1_000)
    expect(notice()).toBeNull()
    act(() => void room.connect('guest'))
    await pass(5_000)
    expect(notice()).toBeNull()
  })

  it('offers the win after two minutes, again two minutes after waiting on, and takes it', async () => {
    const { room, friend } = await sitDown()
    act(() => friend.close())
    await pass(1_500)
    expect(notice()).toHaveTextContent('Ben disconnected. The match is paused until they’re back.')
    expect(screen.getByRole('button', { name: 'Paused' })).toBeDisabled()
    expect(card('5')).toBeDisabled()
    await pass(117_000)
    expect(screen.queryByRole('button', { name: 'Claim the win' })).toBeNull()
    await pass(1_500)
    await press(room, 'Keep waiting')
    expect(screen.queryByRole('button', { name: 'Claim the win' })).toBeNull()
    expect(notice()).toHaveTextContent('Ben disconnected.')
    await pass(120_000)
    await press(room, 'Claim the win')
    expect(screen.getByRole('heading', { name: /^You beat / })).toBeInTheDocument()
    expect(screen.getByText('Ben was gone for two minutes, and you claimed the win in round 1.')).toBeInTheDocument()
  })

  it('goes on waiting when the room doesn’t bear a claim out', async () => {
    const { room, friend } = await sitDown()
    act(() => friend.close())
    await pass(121_500)
    // The page's clock ran ahead of the room's, so the claim changes nothing.
    const post = room.post.bind(room)
    vi.spyOn(room, 'post').mockImplementationOnce((from) => post(from, { type: 'claim' }, 60_000))
    await press(room, 'Claim the win')
    expect(notice()).toHaveTextContent('The match is paused until they’re back.')
    expect(screen.queryByRole('button', { name: 'Claim the win' })).toBeNull()
    await pass(120_000)
    await press(room, 'Claim the win')
    expect(screen.getByRole('heading', { name: /^You beat / })).toBeInTheDocument()
  })

  it('goes on when the friend is back', async () => {
    const { room, friend } = await sitDown()
    act(() => friend.close())
    await pass(130_000)
    expect(screen.getByRole('button', { name: 'Claim the win' })).toBeInTheDocument()
    const back = new FriendSession({ room: ROOM, seat: 'guest', name: 'Ben', transport: room.connect('guest'), secrets: friend.secrets })
    await settle(room)
    expect(notice()).toBeNull()
    await bid(room, '5')
    act(() => back.bid(3))
    await settle(room)
    expect(status()).toHaveTextContent('You 5 · Ben 3')
  })

  it('tells a player who comes back that the friend has gone', async () => {
    const { room, friend } = await sitDown()
    cleanup()
    act(() => friend.close())
    openLobby('host', room)
    await settle(room)
    await pass(1_500)
    expect(notice()).toHaveTextContent('Ben disconnected.')
  })

  it('tells the player who was gone that the win was claimed', async () => {
    const { room, friend } = await sitDown()
    cleanup()
    await pass(120_000)
    act(() => friend.claim())
    await settle(room)
    openLobby('host', room)
    await settle(room)
    expect(screen.getByText('You were gone for two minutes, and Ben claimed the win in round 1.')).toBeInTheDocument()
  })

  it('says when this browser is offline, counts the friend’s time afresh afterwards, and can leave for the bots', async () => {
    const room = new MemoryRoom()
    const friend = new FriendSession({ room: ROOM, seat: 'guest', name: 'Ben', transport: room.connect('guest') })
    let connected: (now: boolean) => void = () => {}
    const onExit = vi.fn()
    const takeSeat = async () => ({
      room: ROOM, seat: 'host' as const, release: () => {},
      transport: Object.assign(room.connect('host'), { onConnection: (handler: (now: boolean) => void) => { connected = handler; return () => {} } }),
    })
    render(<FriendMatch link={{ name: 'Ana', rules: SPRINT, room: ROOM }} takeSeat={takeSeat} settings={FAST} onSettingsChange={() => {}} onRulesClosed={() => {}} onExit={onExit} reviewBid={reviewBid} />)
    await settle(room)
    friend.ready()
    await press(room, 'Ready')
    act(() => friend.close())
    await pass(100_000)
    act(() => connected(false))
    await pass(60_000)
    expect(notice()).toHaveTextContent('You’re offline. Reconnecting automatically.')
    expect(card('5')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Claim the win' })).toBeNull()
    act(() => connected(true))
    await pass(100_000)
    expect(notice()).toHaveTextContent('Ben disconnected.')
    expect(screen.queryByRole('button', { name: 'Claim the win' })).toBeNull()
    await pass(20_000)
    expect(screen.getByRole('button', { name: 'Claim the win' })).toBeInTheDocument()

    act(() => connected(false))
    await pass(1_500)
    await press(room, 'Back to home')
    expect(onExit).toHaveBeenCalledOnce()
  })

  it('keeps trying to reach the room, and says so', async () => {
    const room = new MemoryRoom()
    let attempts = 0
    const takeSeat = async () => {
      attempts += 1
      await new Promise((resolve) => setTimeout(resolve, 15_000))
      if (attempts < 3) throw new SeatProblem('No connection.', 'Unreachable.', true)
      return { room: ROOM, seat: 'host' as const, transport: room.connect('host'), release: () => {} }
    }
    render(<FriendMatch link={{ name: 'Ana', rules: SPRINT, room: ROOM }} takeSeat={takeSeat} settings={FAST} onSettingsChange={() => {}} onRulesClosed={() => {}} onExit={() => {}} reviewBid={reviewBid} />)
    await pass(1_000)
    expect(screen.getByRole('heading', { name: 'Taking a seat…' })).toBeInTheDocument()
    await pass(5_000)
    expect(screen.getByRole('heading', { name: 'No connection.' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('keeps trying by itself')
    await pass(40_000)
    await settle(room)
    expect(screen.getByRole('heading', { name: 'One seat is free.' })).toBeInTheDocument()
  })
})

describe('after a match', () => {
  /** Ana takes the first round with a 5 over Ben's 3 and loses the second with her Ace, then Ben resigns. */
  async function playTwoRounds() {
    const { room, friend } = await sitDown()
    for (const [mine, theirs] of [['5', 3], ['A', 6]] as const) {
      await bid(room, mine)
      act(() => friend.bid(theirs))
      await settle(room)
      await skipReveal(room)
    }
    act(() => friend.resign())
    await settle(room)
    return { room, friend }
  }

  it('looks back on the match with the friend’s name in it', async () => {
    await playTwoRounds()
    const chart = document.querySelector('.score-chart')
    expect(chart).toHaveTextContent(/You \d+Ben \d+Points after each of 2 rounds/)
    expect(document.querySelector('.key-moments')).toHaveTextContent(/(You|Ben) took \d+ points in round/)
    const rounds = [...document.querySelectorAll('.round-recap tbody tr')]
    expect(rounds).toHaveLength(2)
    expect(document.querySelector('.round-recap thead')).toHaveTextContent('RdPrizeYouBenResult')
    expect(rounds[0].querySelector('.outcome')).toHaveTextContent(/^You \+\d+$/)
    expect(rounds[1].querySelector('.outcome')).toHaveTextContent(/^Ben \+\d+$/)
    expect(document.querySelector('.results-card')).not.toHaveTextContent(/\bbot\b/i)
  })

  it('reviews either player’s bids', async () => {
    const { room } = await playTwoRounds()
    const review = screen.getByRole('region', { name: 'Coach’s review' })
    expect(review).toHaveTextContent('See which of your bids were good, and what would have been better.')
    expect(reviewBid).not.toHaveBeenCalled()
    await press(room, 'Review my bids')
    expect(screen.getByRole('list', { name: 'Your bids by grade' })).toBeInTheDocument()
    expect(review).toHaveTextContent('None of your 2 bids were good.')
    expect(review).toHaveTextContent(/You bid A on the .* your chance to win went from 60% to 20%\. A 7 was better/)
    // Each position is read under the match's rules, with the reviewed player's own hand.
    expect(reviewBid.mock.calls.map(([, position]) => position.own)).toEqual([[1, 2, 3, 4, 5, 6, 7], [1, 2, 3, 4, 6, 7]])
    expect(reviewBid.mock.calls.every(([rules]) => JSON.stringify(rules) === JSON.stringify(SPRINT))).toBe(true)

    await press(room, 'Ben’s bids')
    expect(screen.getByRole('button', { name: 'Ben’s bids' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('list', { name: 'Ben’s bids by grade' })).toBeInTheDocument()
    expect(review).toHaveTextContent(/Ben bid 3 on the .* their chance to win went from 60% to 33%/)
    expect(review).not.toHaveTextContent('your bids')
    expect(reviewBid.mock.calls.slice(2).map(([, position]) => position.own)).toEqual([[1, 2, 3, 4, 5, 6, 7], [1, 2, 4, 5, 6, 7]])
    expect(document.querySelector('.round-recap-note')).toHaveTextContent('The grades are for Ben’s bids.')
    // Both reviews are kept.
    await press(room, 'Your bids')
    expect(screen.getByRole('list', { name: 'Your bids by grade' })).toBeInTheDocument()
    expect(reviewBid).toHaveBeenCalledTimes(4)
  })

  it('has nothing to look back on when no round was played', async () => {
    const { room, friend } = await sitDown()
    act(() => friend.resign())
    await settle(room)
    expect(screen.getByRole('heading', { name: /^You beat / })).toBeInTheDocument()
    for (const part of ['.score-chart', '.coach-review', '.round-recap']) expect(document.querySelector(part)).toBeNull()
    expect(onFinished).toHaveBeenCalledOnce()
  })

  it('hands each finished match to the record once, before the last reveal, and again after a reload', async () => {
    const { room, friend } = await sitDown()
    for (let card = 1; card <= 7; card += 1) {
      await bid(room, card === 1 ? 'A' : String(card))
      act(() => friend.bid((card === 7 ? 1 : card + 1) as Rank))
      await settle(room)
      if (card < 7) {
        await skipReveal(room)
        expect(onFinished).not.toHaveBeenCalled()
      }
    }
    expect(table()).toHaveClass('is-revealing')
    expect(onFinished).toHaveBeenCalledOnce()
    const [first] = onFinished.mock.calls
    expect(first).toMatchObject([ROOM, 'host', 'Ben', { game: 0, rules: SPRINT, outcome: { by: 'score' } }])
    expect(first[3].bids).toHaveLength(7)
    await skipReveal(room)
    await press(room, /^Rematch/)
    friend.rematch()
    await settle(room)
    expect(onFinished).toHaveBeenCalledOnce()
    friend.ready()
    await settle(room)
    act(() => friend.resign())
    await settle(room)
    expect(onFinished.mock.calls.map(([, , , result]) => [result.game, result.outcome.by])).toEqual([[0, 'score'], [1, 'resign']])
    cleanup()
    openLobby('host', room)
    await settle(room)
    expect(onFinished.mock.calls.slice(2)).toEqual(onFinished.mock.calls.slice(0, 2))
  })

  it('plays a rematch under the same rules once both ask, with the seed roles swapped', async () => {
    const { room, friend } = await sitDown()
    act(() => friend.resign())
    await settle(room)
    expect(screen.getByText('A rematch keeps the same rules.')).toBeInTheDocument()
    await press(room, /^Rematch/)
    expect(screen.getByText('Waiting for Ben to accept the rematch.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Rematch/ })).toBeDisabled()
    friend.rematch()
    await settle(room)
    expect(screen.getByRole('heading', { name: 'Dealing the cards…' })).toBeInTheDocument()
    friend.ready() // the friend's own screen would do this
    await settle(room)
    expect(friend.view).toMatchObject({ game: 1, phase: 'bidding', rules: SPRINT })
    expect(room.log.filter((entry) => (entry.body as { type: string }).type === 'seed-commit').map((entry) => entry.from)).toEqual(['host', 'guest'])

    // The new table starts from nothing and plays on as usual.
    expect(document.querySelectorAll('.human-hand button')).toHaveLength(7)
    expect(document.querySelectorAll('.history-list li')).toHaveLength(0)
    await bid(room, '5')
    act(() => friend.bid(3))
    await settle(room)
    expect(status()).toHaveTextContent('You 5 · Ben 3')
    await skipReveal(room)
    act(() => friend.resign())
    await settle(room)
    expect(screen.getByText('Ben resigned in round 2.')).toBeInTheDocument()
  })

  it('deals the rematch to a player who comes back after both asked for it', async () => {
    const { room, friend } = await sitDown()
    act(() => friend.resign())
    await settle(room)
    await press(room, /^Rematch/)
    cleanup()
    friend.rematch()
    await settle(room)
    friend.ready() // the friend's own screen would do this
    await settle(room)
    openLobby('host', room)
    await settle(room)
    expect(friend.view).toMatchObject({ game: 1, phase: 'bidding' })
    expect(table()).toBeInTheDocument()
  })

  it('says when the friend wants a rematch, or has gone', async () => {
    const { room, friend } = await sitDown()
    act(() => friend.resign())
    await settle(room)
    friend.rematch()
    await settle(room)
    expect(screen.getByText('Ben wants a rematch.')).toBeInTheDocument()
    act(() => friend.close())
    expect(screen.getByText('Ben isn’t connected right now.')).toBeInTheDocument()
  })

  it('offers no rematch in a room that has closed', async () => {
    const { room, friend, end } = await sitDown()
    act(() => friend.resign())
    await settle(room)
    await end('spent')
    expect(screen.getByRole('heading', { name: /^You beat / })).toBeInTheDocument()
    expect(screen.getByText(/^No rematch in this room\. It has seen as many moves/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Rematch/ })).toBeNull()
  })

  it('offers no rematch in a room without space for one', async () => {
    const { room, friend } = await sitDown(100)
    act(() => friend.resign())
    await settle(room)
    expect(screen.getByText(/^No rematch in this room\. It has seen as many moves/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Rematch/ })).toBeNull()
  })

  it('shows the result at once to a player who left and came back', async () => {
    const { room, friend } = await sitDown()
    await bid(room, '5')
    act(() => friend.bid(3))
    await settle(room)
    await skipReveal(room)
    act(() => friend.resign())
    await settle(room)
    cleanup()
    openLobby('host', room)
    await settle(room)
    expect(screen.getByText('Ben resigned in round 2.')).toBeInTheDocument()
  })
})
