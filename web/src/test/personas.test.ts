import { describe, expect, it } from 'vitest'
import { LADDER_PERSONAS, PERSONAS, personaFor } from '../game/personas'

describe('tier personas', () => {
  it('has one distinct persona per tier, in picker order', () => {
    expect(PERSONAS.map((persona) => persona.id)).toEqual(['beginner', 'casual', 'skilled', 'expert', 'adaptive'])
    expect(LADDER_PERSONAS.map((persona) => persona.id)).toEqual(['beginner', 'casual', 'skilled', 'expert'])
    for (const key of ['name', 'style', 'accent', 'number'] as const) {
      expect(new Set(PERSONAS.map((persona) => persona[key])).size).toBe(PERSONAS.length)
    }
  })

  it('looks a persona up by tier', () => {
    expect(personaFor('expert').name).toBe('Sable')
    expect(personaFor('beginner').tier).toBe('Beginner')
  })

  it('keeps every accent light enough for the dark crest ink (4.5:1 against #0e2d27)', () => {
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((index) => {
        const channel = parseInt(hex.slice(index, index + 2), 16) / 255
        return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const ink = luminance('#0e2d27')
    for (const persona of PERSONAS) {
      expect((luminance(persona.accent) + 0.05) / (ink + 0.05)).toBeGreaterThanOrEqual(4.5)
    }
  })
})
