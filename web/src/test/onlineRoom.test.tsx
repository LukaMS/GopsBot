// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { App } from '../App'
import { CopyLink } from '../components/CopyLink'
import { loadFriendMatch, saveFriendMatch } from '../game/storage'
import { newRoomCode, parseRoomLink, readRoomCode, relayUrl, roomUrl } from '../net/onlineRoom'
import { NO_SECRETS } from '../net/session'

describe('a ?room= link', () => {
  it('names the room in capitals, mistyped or not', () => {
    expect(parseRoomLink('')).toBeNull()
    expect(parseRoomLink('?friend=local')).toBeNull()
    expect(parseRoomLink('?room=')).toBeNull()
    expect(parseRoomLink('?room=abc234')).toBe('ABC234')
    expect(parseRoomLink('?room=ab-1')).toBe('AB-1')
  })

  it('is made for whatever page the game is on', () => {
    expect(roomUrl('https://lukams.github.io/GopsBot/?seed=4#rival', 'ABC234')).toBe('https://lukams.github.io/GopsBot/?room=ABC234')
  })
})

describe('a room code', () => {
  it('has 6 characters, none of them easily confused', () => {
    // Every byte value, so every character of the alphabet comes up.
    const codes = Array.from({ length: 256 }, (_, byte) => newRoomCode((length) => new Uint8Array(length).fill(byte)))
    expect(new Set(codes.join('')).size).toBe(32)
    for (const code of [...codes, newRoomCode()]) expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/)
  })

  it('is read however it was typed, or from a pasted link', () => {
    for (const typed of ['K7MW3P', ' k7mw3p ', 'K7M-W3P', 'k7m w3p', 'https://lukams.github.io/GopsBot/?room=K7MW3P']) expect(readRoomCode(typed)).toBe('K7MW3P')
    for (const typed of ['', 'K7MW3', 'K7MW3PX', 'K0MW3P', 'KOMW3P', 'K1MW3P', 'KIMW3P', 'https://lukams.github.io/GopsBot/']) expect(readRoomCode(typed)).toBeNull()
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

describe('the home screen’s friend section', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubEnv('VITE_RELAY_URL', 'wss://relay.test')
    vi.stubGlobal('scrollTo', () => {})
    // jsdom has no layout to scroll.
    Element.prototype.scrollIntoView = () => {}
    // Never answers, so the app stays on its way to the room.
    vi.stubGlobal('WebSocket', class { static readonly OPEN = 1; close() {} })
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/')
  })
  const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  const saved = () => (JSON.parse(localStorage.getItem('gops.player-data.v1') ?? '{}') as { settings?: { playerName?: string } }).settings?.playerName

  it('is offered only where there is a relay', () => {
    vi.stubEnv('VITE_RELAY_URL', '')
    render(<App />)
    expect(screen.queryByRole('button', { name: /^Create a room/ })).toBeNull()
  })

  it('creates a room with a new code in the address, and remembers the name', () => {
    render(<App />)
    type('Your name', '  Ana ')
    fireEvent.click(screen.getByRole('button', { name: /^Create a room/ }))
    expect(window.location.search).toMatch(/^\?room=[A-HJ-NP-Z2-9]{6}$/)
    expect(saved()).toBe('Ana')
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }))
    expect(window.location.search).toBe('')
    expect(screen.getByLabelText('Your name')).toHaveValue('Ana')
  })

  it('names a mistyped code beside the field, and joins by a good one', () => {
    render(<App />)
    type('Or join with a code', 'K0MW3P')
    fireEvent.click(screen.getByRole('button', { name: 'Join' }))
    expect(screen.getByRole('alert')).toHaveTextContent('never 0, O, 1 or I')
    expect(window.location.search).toBe('')
    type('Or join with a code', 'k7m w3p')
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Join' }))
    expect(window.location.search).toBe('?room=K7MW3P')
  })

  it('treats a link as an invitation, and turning it down clears the address', () => {
    window.history.replaceState(null, '', '/?room=k7mw3p')
    render(<App />)
    expect(screen.getByRole('heading', { name: 'A seat is waiting for you.' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(window.location.search).toBe('')
    expect(screen.getByRole('button', { name: /^Create a room/ })).toBeInTheDocument()
  })
})

describe('sharing a link', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('uses the share sheet only where there is one', () => {
    const { unmount } = render(<CopyLink url="https://gops.test/?room=ABC234" label="Room link" shareText="Play me:" />)
    expect(screen.queryByRole('button', { name: 'Share link' })).toBeNull()
    unmount()
    const share = vi.fn(() => Promise.reject(new Error('closed')))
    vi.stubGlobal('navigator', { share })
    render(<CopyLink url="https://gops.test/?room=ABC234" label="Room link" shareText="Play me:" />)
    fireEvent.click(screen.getByRole('button', { name: 'Share link' }))
    expect(share).toHaveBeenCalledWith({ text: 'Play me:', url: 'https://gops.test/?room=ABC234' })
  })
})

describe('coming back to a room', () => {
  const token = 'a'.repeat(32)
  const saved = { room: 'K7MW3P', token, secrets: NO_SECRETS, status: 'playing' as const, friend: 'Ben', table: { round: 3, deckSize: 7, mine: 5, theirs: 2 } }
  let sockets: { url: string; protocols: string[]; onmessage?: (event: { data: string }) => void; onclose?: (event: { code: number }) => void }[] = []
  beforeEach(() => {
    localStorage.clear()
    sockets = []
    vi.stubEnv('VITE_RELAY_URL', 'wss://relay.test')
    vi.stubGlobal('scrollTo', () => {})
    Element.prototype.scrollIntoView = () => {}
    vi.stubGlobal('WebSocket', class {
      static readonly OPEN = 1
      constructor(readonly url: string, readonly protocols: string[]) { sockets.push(this) }
      send() {}
      close() {}
    })
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/')
  })
  const relay = (...frames: object[]) => act(async () => { for (const frame of frames) sockets.at(-1)?.onmessage?.({ data: JSON.stringify(frame) }) })

  it('takes the saved seat again after a reload, without an invitation', async () => {
    saveFriendMatch(saved)
    window.history.replaceState(null, '', '/?room=K7MW3P')
    render(<App />)
    await act(async () => {})
    expect(sockets).toHaveLength(1)
    expect(sockets[0].url).toBe('wss://relay.test/room/K7MW3P?since=0&open=join')
    expect(sockets[0].protocols[1]).toBe(token)
  })

  it('still shows the invitation to another room, or to one that was left', async () => {
    saveFriendMatch({ ...saved, status: 'lobby', left: true })
    window.history.replaceState(null, '', '/?room=K7MW3P')
    const { unmount } = render(<App />)
    expect(screen.getByRole('heading', { name: 'A seat is waiting for you.' })).toBeInTheDocument()
    unmount()
    saveFriendMatch(saved)
    window.history.replaceState(null, '', '/?room=ABC234')
    render(<App />)
    // Accepting it would leave Ben waiting, so the match with him comes first.
    fireEvent.click(screen.getByRole('button', { name: /^Join the room/ }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Your match with Ben in room K7MW3P isn’t over.')
    expect(sockets).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Rejoin match' }))
    await act(async () => {})
    expect(window.location.search).toBe('?room=K7MW3P')
    expect(sockets[0].protocols[1]).toBe(token)
  })

  it('offers the match on the home screen, and forgets it once the room is gone', async () => {
    saveFriendMatch(saved)
    render(<App />)
    expect(screen.getByRole('heading', { name: 'Round 3 of 7 · You 5 — 2 Ben' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Rejoin match/ }))
    await act(async () => {})
    await act(async () => sockets[0].onclose?.({ code: 4002 }))
    expect(screen.getByRole('heading', { name: 'There’s no such room.' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back to home' }))
    expect(screen.queryByRole('button', { name: /^Rejoin match/ })).toBeNull()
    expect(loadFriendMatch()).toBeNull()
  })

  it('saves a new seat as soon as it has one, and leaves it to the tab that took it over', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: /^Create a room/ }))
    await act(async () => {})
    expect(loadFriendMatch()).toBeNull()
    await relay({ kind: 'welcome', seat: 'host', rivalOnline: false, limit: 2000 }, { kind: 'synced' })
    const mine = loadFriendMatch()
    expect(mine).toMatchObject({ status: 'lobby', token: sockets[0].protocols[1], room: window.location.search.slice(-6) })
    await act(async () => sockets[0].onclose?.({ code: 4004 }))
    expect(screen.getByRole('heading', { name: 'You’re playing somewhere else.' })).toBeInTheDocument()
    expect(loadFriendMatch()).toMatchObject({ token: mine?.token })
  })
})
