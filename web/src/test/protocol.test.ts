import { PROTOCOL_VERSION, bidCommitHash, cleanName, dealSeed, isValidName, newSecret, parseMessage, seedCommitHash } from '../net/protocol'
import { sha256, sha256Hex, toHex } from '../net/sha256'

async function subtleHex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
}

describe('sha256', () => {
  it('matches the FIPS 180-4 examples', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    )
  })

  it('agrees with crypto.subtle at every padding boundary and on random bytes', async () => {
    const encoder = new TextEncoder()
    for (let length = 0; length <= 300; length += 1) {
      const bytes = new Uint8Array(length)
      crypto.getRandomValues(bytes)
      expect(toHex(sha256(bytes))).toBe(await subtleHex(bytes))
    }
    const text = 'gops-bid|v1|ROOM#0|13|guest|7|ñ✓'
    expect(sha256Hex(text)).toBe(await subtleHex(encoder.encode(text)))
  })
})

describe('protocol messages', () => {
  it('parses every message type and drops unknown fields', () => {
    const hash = 'a'.repeat(64)
    const secret = 'b'.repeat(32)
    expect(parseMessage({ type: 'hello', version: PROTOCOL_VERSION, name: 'Ana', extra: 1 })).toEqual({ type: 'hello', version: PROTOCOL_VERSION, name: 'Ana' })
    expect(parseMessage({ type: 'rules', deckSize: 9, tieRule: 'discard', prizeOrder: 'open' })).toEqual({ type: 'rules', deckSize: 9, tieRule: 'discard', prizeOrder: 'open' })
    expect(parseMessage({ type: 'ready', rules: 3, extra: 1 })).toEqual({ type: 'ready', rules: 3 })
    expect(parseMessage({ type: 'seed-commit', hash })).toEqual({ type: 'seed-commit', hash })
    expect(parseMessage({ type: 'seed', half: secret })).toEqual({ type: 'seed', half: secret })
    expect(parseMessage({ type: 'commit', round: 3, hash })).toEqual({ type: 'commit', round: 3, hash })
    expect(parseMessage({ type: 'reveal', round: 3, bid: 14, nonce: secret })).toEqual({ type: 'reveal', round: 3, bid: 14, nonce: secret })
    expect(parseMessage({ type: 'resign' })).toEqual({ type: 'resign' })
    expect(parseMessage({ type: 'claim', after: 12, extra: 1 })).toEqual({ type: 'claim', after: 12 })
    expect(parseMessage({ type: 'rematch' })).toEqual({ type: 'rematch' })
  })

  it('returns null for anything malformed, without throwing', () => {
    const hash = 'a'.repeat(64)
    const secret = 'b'.repeat(32)
    const bad: unknown[] = [
      null,
      undefined,
      7,
      'hello',
      [],
      [{ type: 'resign' }],
      {},
      { type: 'shout' },
      { type: 'hello', version: '1', name: 'Ana' },
      { type: 'hello', version: 1, name: 'a name that is far too long' },
      { type: 'hello', version: 1, name: 'tab\there' },
      { type: 'hello', version: 1, name: 'evil\u202Eeman' },
      { type: 'hello', version: 1 },
      { type: 'rules', deckSize: 8, tieRule: 'carry', prizeOrder: 'hidden' },
      { type: 'rules', deckSize: 13, tieRule: 'split', prizeOrder: 'hidden' },
      { type: 'ready' },
      { type: 'ready', rules: -1 },
      { type: 'claim' },
      { type: 'claim', after: 1.5 },
      { type: 'seed-commit', hash: hash.toUpperCase() },
      { type: 'seed', half: secret.slice(1) },
      { type: 'commit', round: 0, hash },
      { type: 'commit', round: 1.5, hash },
      { type: 'commit', round: 1, hash: hash.slice(2) },
      { type: 'reveal', round: 1, bid: 2.5, nonce: secret },
      { type: 'reveal', round: 1, bid: '7', nonce: secret },
      { type: 'reveal', round: 1, bid: 7, nonce: 'zz'.repeat(16) },
      { type: '__proto__' },
    ]
    for (const body of bad) expect(parseMessage(body), JSON.stringify(body)).toBeNull()
  })

  it('limits names to 16 characters, counting an emoji as one', () => {
    expect(isValidName('')).toBe(true)
    expect(isValidName('🃏'.repeat(16))).toBe(true)
    expect(isValidName('🃏'.repeat(17))).toBe(false)
  })

  it('binds a commit to the match, round, seat, card and nonce', () => {
    const nonce = newSecret()
    const base = bidCommitHash('ROOM#0', 4, 'host', 9, nonce)
    expect(base).toMatch(/^[0-9a-f]{64}$/)
    expect(bidCommitHash('ROOM#0', 4, 'host', 9, nonce)).toBe(base)
    for (const changed of [
      bidCommitHash('ROOM#1', 4, 'host', 9, nonce),
      bidCommitHash('ROOM#0', 5, 'host', 9, nonce),
      bidCommitHash('ROOM#0', 4, 'guest', 9, nonce),
      bidCommitHash('ROOM#0', 4, 'host', 10, nonce),
      bidCommitHash('ROOM#0', 4, 'host', 9, newSecret()),
    ]) {
      expect(changed).not.toBe(base)
    }
  })

  it('draws a 32-bit seed that depends on both halves', () => {
    const host = newSecret()
    const guest = newSecret()
    const seed = dealSeed('ROOM#0', host, guest)
    expect(Number.isInteger(seed) && seed >= 0 && seed < 2 ** 32).toBe(true)
    expect(dealSeed('ROOM#0', host, guest)).toBe(seed)
    expect(dealSeed('ROOM#0', host, newSecret())).not.toBe(seed)
    expect(dealSeed('ROOM#0', newSecret(), guest)).not.toBe(seed)
    expect(dealSeed('ROOM#1', host, guest)).not.toBe(seed)
    expect(seedCommitHash('ROOM#0', host)).not.toBe(seedCommitHash('ROOM#1', host))
  })

  it('makes 128-bit secrets', () => {
    const secrets = new Set(Array.from({ length: 50 }, () => newSecret()))
    expect(secrets.size).toBe(50)
    for (const secret of secrets) expect(secret).toMatch(/^[0-9a-f]{32}$/)
  })
})

describe('a typed name', () => {
  it('is trimmed, stripped of invisible characters and cut to length', () => {
    expect(cleanName('  Ana ')).toBe('Ana')
    expect(cleanName('a\u202Eb\tc')).toBe('abc')
    expect(cleanName('fifteen letters and more')).toBe('fifteen letters')
    expect(cleanName('   ')).toBe('')
    for (const typed of ['🂡'.repeat(20), 'x'.repeat(40), 'a\u0000b']) expect(isValidName(cleanName(typed))).toBe(true)
  })
})
