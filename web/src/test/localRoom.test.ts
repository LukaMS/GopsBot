// @vitest-environment jsdom
import { parseFriendLink, takeLocalSeat } from '../net/localRoom'
import { STANDARD_RULES } from '../net/protocol'

describe('a ?friend=local link', () => {
  it('is only read from friend=local', () => {
    expect(parseFriendLink('')).toBeNull()
    expect(parseFriendLink('?friend=ABC234')).toBeNull()
    expect(parseFriendLink('?seed=42&tier=casual')).toBeNull()
    expect(parseFriendLink('?friend=local')).toEqual({ name: null, rules: STANDARD_RULES })
  })

  it('carries a name and the rules', () => {
    expect(parseFriendLink('?friend=local&name=Ana&cards=7&ties=discard&order=open')).toEqual({
      name: 'Ana',
      rules: { deckSize: 7, tieRule: 'discard', prizeOrder: 'open' },
    })
  })

  it('falls back to the defaults for anything it can’t use', () => {
    expect(parseFriendLink('?friend=local&name=%20&cards=8&ties=maybe&order=')).toEqual({ name: null, rules: STANDARD_RULES })
    expect(parseFriendLink('?friend=local&name=seventeen-letters')?.name).toBeNull()
    expect(parseFriendLink('?friend=local&name=a%E2%80%AEb')?.name).toBeNull()
  })
})

describe('taking a seat', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('gives the host’s seat, then the guest’s, then none until one is released', async () => {
    const held = new Set<string>()
    const request = async (name: string, _: unknown, grant: (lock: object | null) => Promise<void> | undefined) => {
      if (held.has(name)) return grant(null)
      held.add(name)
      await grant({})
      held.delete(name)
    }
    vi.stubGlobal('navigator', { locks: { request } })
    const host = await takeLocalSeat()
    const guest = await takeLocalSeat()
    expect(host?.seat).toBe('host')
    expect(guest?.seat).toBe('guest')
    expect(await takeLocalSeat()).toBeNull()
    guest?.transport.close()
    guest?.release()
    await Promise.resolve()
    const next = await takeLocalSeat()
    expect(next?.seat).toBe('guest')
    next?.transport.close()
    host?.transport.close()
  })

  it('says so when the browser can’t share a table', async () => {
    vi.stubGlobal('navigator', {})
    await expect(takeLocalSeat()).rejects.toThrow(/two tabs/)
  })
})
