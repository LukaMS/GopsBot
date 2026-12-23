import type { Difficulty } from './engine'

/**
 * Who each tier is, as a person sits across the table (plan 4.1). The copy speaks to temperament
 * and difficulty only: it must not describe how the engines play (plan 2.3), or it hands the
 * player a counter-strategy. Echo (plan 6.5) is the exception: that it learns from your matches
 * is the point of playing it, so its copy says so, but not how.
 */
export interface Persona {
  readonly id: Difficulty
  /** The tier, as the picker and the Play button call it. */
  readonly tier: string
  /** The name the rival goes by at the table. */
  readonly name: string
  /** A sentence of colour for the picker. */
  readonly detail: string
  /** A light colour for the crest. Every crest is drawn with dark ink on it, so each stays above 4.5:1. */
  readonly accent: string
}

export const PERSONAS: readonly Persona[] = [
  {
    id: 'beginner',
    tier: 'Beginner',
    name: 'Pip',
    detail: 'A friendly first rival. Wins a few, loses more.',
    accent: '#a9d6a3',
  },
  {
    id: 'casual',
    tier: 'Casual',
    name: 'Juno',
    detail: 'Plays a fair game without trying too hard. Good for relaxed matches.',
    accent: '#ecc872',
  },
  {
    id: 'skilled',
    tier: 'Skilled',
    name: 'Mara',
    detail: 'A seasoned player who gives little away. Expect a real contest.',
    accent: '#86c8d8',
  },
  {
    id: 'expert',
    tier: 'Expert',
    name: 'Sable',
    detail: 'The strongest rival at the table. Few players leave with a win.',
    accent: '#e8998a',
  },
  {
    id: 'adaptive',
    tier: 'Adaptive',
    name: 'Echo',
    detail: 'Learns from every match you play on this device, then bids against your habits.',
    accent: '#c9b8e8',
  },
]

/** The four calibrated rivals, in ladder order; Echo sits apart from them. */
export const LADDER_PERSONAS: readonly Persona[] = PERSONAS.filter((persona) => persona.id !== 'adaptive')

export function personaFor(difficulty: Difficulty): Persona {
  return PERSONAS.find((persona) => persona.id === difficulty) ?? PERSONAS[0]
}
