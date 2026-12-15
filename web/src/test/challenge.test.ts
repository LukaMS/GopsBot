import { describe, expect, it } from 'vitest'
import { challengeUrl, parseChallenge } from '../game/challenge'

describe('challenge links', () => {
  it('reads a seed and a tier', () => {
    expect(parseChallenge('?seed=42&tier=casual')).toEqual({ seed: 42, tier: 'casual' })
    expect(parseChallenge('?tier=expert&seed=4294967295')).toEqual({ seed: 4294967295, tier: 'expert' })
    expect(parseChallenge('?seed=0&tier=beginner')).toEqual({ seed: 0, tier: 'beginner' })
  })

  it('ignores links that are missing a part or are malformed', () => {
    const bad = [
      '',
      '?seed=42',
      '?tier=casual',
      '?seed=&tier=casual',
      '?seed=-1&tier=casual',
      '?seed=4.5&tier=casual',
      '?seed=1e3&tier=casual',
      '?seed=abc&tier=casual',
      '?seed=4294967296&tier=casual',
      '?seed=42&tier=master',
      '?seed=42&tier=Casual',
    ]
    for (const search of bad) expect(parseChallenge(search)).toBeNull()
  })

  it('builds a link on the same page, replacing any other query and hash', () => {
    const url = challengeUrl('https://example.test/GopsBot/results?old=1#top', { seed: 42, tier: 'skilled' })
    expect(url).toBe('https://example.test/GopsBot/results?seed=42&tier=skilled')
  })

  it('round-trips through the query string', () => {
    const link = challengeUrl('https://example.test/GopsBot/', { seed: 1234567, tier: 'beginner' })
    expect(parseChallenge(new URL(link).search)).toEqual({ seed: 1234567, tier: 'beginner' })
  })
})
