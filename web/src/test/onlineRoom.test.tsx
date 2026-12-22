import { act, render, screen } from '@testing-library/react'
import { App } from '../App'
import { FriendMatch } from '../components/FriendMatch'
import { DEFAULT_SETTINGS } from '../game/storage'
import { FriendSession } from '../net/friendSession'
import { parseRoomLink, relayUrl } from '../net/onlineRoom'
import { STANDARD_RULES } from '../net/protocol'
import { MemoryRoom, type RoomEnd } from '../net/transport'

describe('a ?room= link', () => {
  it('names the room in capitals, with the name and rules of any friend link', () => {
    expect(parseRoomLink('')).toBeNull()
    expect(parseRoomLink('?friend=local')).toBeNull()
    expect(parseRoomLink('?room=')).toBeNull()
    expect(parseRoomLink('?room=abc234')).toEqual({ room: 'ABC234', name: null, rules: STANDARD_RULES })
    expect(parseRoomLink('?room=ABC234&name=Ana&cards=7&ties=discard')).toEqual({ room: 'ABC234', name: 'Ana', rules: { deckSize: 7, tieRule: 'discard', prizeOrder: 'hidden' } })
  })
})

describe('the relay’s address', () => {
  it('takes the address wrangler prints, and nothing else', () => {
    expect(relayUrl('https://gops-relay.someone.workers.dev')).toBe('wss://gops-relay.someone.workers.dev')
    expect(relayUrl(' wss://relay.example/ ')).toBe('wss://relay.example')
    expect(relayUrl('ws://127.0.0.1:8788')).toBe('ws://127.0.0.1:8788')
    // GitHub passes an unset variable on as an empty string.
    for (const unusable of [undefined, '', '  ', 'gops-relay.someone.workers.dev', 'https://']) expect(relayUrl(unusable)).toBeNull()
  })
})

describe('opening a room', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    window.history.replaceState(null, '', '/')
  })

  it('says online play isn’t set up without a relay, and leads back to the game', async () => {
    vi.stubEnv('VITE_RELAY_URL', '')
    window.history.replaceState(null, '', '/?room=ABC234')
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Online play isn’t set up.' })).toBeInTheDocument()
    act(() => screen.getByRole('button', { name: 'Back to home' }).click())
    expect(window.location.search).toBe('')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('names a code that can’t be one', async () => {
    vi.stubEnv('VITE_RELAY_URL', 'wss://relay.test')
    window.history.replaceState(null, '', '/?room=ab-1')
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'That isn’t a room code.' })).toBeInTheDocument()
  })
})

describe('a room that ends under the players', () => {
  async function sitDown() {
    const room = new MemoryRoom()
    let end: (reason: RoomEnd) => void = () => {}
    const ended = new Promise<RoomEnd>((resolve) => { end = resolve })
    const takeSeat = async () => ({ room: 'ABC234', seat: 'host' as const, transport: Object.assign(room.connect('host'), { ended }), release: () => {} })
    render(<FriendMatch link={{ name: 'Ana', rules: { ...STANDARD_RULES, deckSize: 7 }, room: 'ABC234' }} takeSeat={takeSeat} settings={DEFAULT_SETTINGS} onSettingsChange={() => {}} onRulesClosed={() => {}} onExit={() => {}} />)
    await act(async () => room.settle())
    return { room, end: (reason: RoomEnd) => act(async () => { end(reason); await room.settle() }) }
  }

  it('shows the address to share while waiting, and says when the seat was opened elsewhere', async () => {
    const { end } = await sitDown()
    expect(screen.getByText(`${window.location.origin}/?room=ABC234`)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /second tab/ })).toBeNull()
    await end('replaced')
    expect(screen.getByRole('heading', { name: 'You’re playing somewhere else.' })).toBeInTheDocument()
  })

  it('keeps a finished match’s result', async () => {
    const { room, end } = await sitDown()
    const friend = new FriendSession({ room: 'ABC234', seat: 'guest', name: 'Ben', transport: room.connect('guest') })
    friend.ready()
    await act(async () => room.settle())
    await act(async () => { friend.resign(); await room.settle() })
    expect(screen.getByRole('heading', { name: 'You take it.' })).toBeInTheDocument()
    await end('expired')
    expect(screen.getByRole('heading', { name: 'You take it.' })).toBeInTheDocument()
  })
})
