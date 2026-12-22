import { act, fireEvent, render, screen } from '@testing-library/react'
import { App } from '../App'
import { CopyLink } from '../components/CopyLink'
import { newRoomCode, parseRoomLink, readRoomCode, relayUrl, roomUrl } from '../net/onlineRoom'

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
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull()
    unmount()
    const share = vi.fn(() => Promise.reject(new Error('closed')))
    vi.stubGlobal('navigator', { share })
    render(<CopyLink url="https://gops.test/?room=ABC234" label="Room link" shareText="Play me:" />)
    fireEvent.click(screen.getByRole('button', { name: 'Share' }))
    expect(share).toHaveBeenCalledWith({ text: 'Play me:', url: 'https://gops.test/?room=ABC234' })
  })
})
