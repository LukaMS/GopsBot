import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { FriendMatch } from '../components/FriendMatch'
import { DEFAULT_SETTINGS } from '../game/storage'
import type { Rank } from '../game/engine'
import { FriendSession } from '../net/friendSession'
import { STANDARD_RULES, type MatchRules } from '../net/protocol'
import { MemoryRoom } from '../net/transport'

const ROOM = 'TESTRM'
const FAST = { ...DEFAULT_SETTINGS, revealSpeed: 'fast' as const, tapToPlay: false }

/** The player is the host at the screen; the friend is a bare session on the same in-memory room. */
async function sitDown(rules: MatchRules = { ...STANDARD_RULES, deckSize: 7 }) {
  const room = new MemoryRoom()
  const onExit = vi.fn()
  const takeSeat = async () => ({ room: ROOM, seat: 'host' as const, transport: room.connect('host'), release: () => {} })
  render(<FriendMatch link={{ name: 'Ana', rules }} takeSeat={takeSeat} settings={FAST} onSettingsChange={() => {}} onRulesClosed={() => {}} onExit={onExit} />)
  await settle(room)
  expect(screen.getByRole('heading', { name: 'One seat is free.' })).toBeInTheDocument()
  const friend = new FriendSession({ room: ROOM, seat: 'guest', name: 'Ben', transport: room.connect('guest') })
  friend.ready()
  await settle(room)
  return { room, friend, onExit }
}

const settle = (room: MemoryRoom) => act(async () => room.settle())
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
  it('locks my bid face down, waits for the friend by name, then reveals both', async () => {
    const { room, friend } = await sitDown()
    expect(document.querySelector('.rival-name')).toHaveTextContent('Ben')
    expect(screen.queryByRole('button', { name: 'Hint' })).toBeNull()
    expect(status()).toHaveTextContent('Choose one card')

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
    expect(document.querySelector('.history-list li')).toHaveTextContent('You 5 · Ben 3')
    expect(status()).toHaveTextContent('Choose one card')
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
    fireEvent.click(screen.getByRole('button', { name: 'Back to home' }))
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
    expect(document.querySelector('.final-score')).toHaveTextContent(`You${match?.botScore}—Ben${match?.humanScore}`)
  })

  it('stops without a winner when the friend breaks the rules', async () => {
    const { room } = await sitDown()
    act(() => void room.post('guest', { type: 'commit', round: 4, hash: 'a'.repeat(64) }))
    await settle(room)
    expect(screen.getByRole('heading', { name: 'The match stopped.' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Nobody wins or loses')
  })

  it('says when both seats are taken', async () => {
    render(<FriendMatch link={{ name: null, rules: STANDARD_RULES }} takeSeat={async () => null} settings={FAST} onSettingsChange={() => {}} onRulesClosed={() => {}} onExit={() => {}} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('already sitting')
  })
})
