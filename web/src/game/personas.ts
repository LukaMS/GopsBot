import type { Difficulty } from './engine'

/**
 * Who each tier is, as a person sits across the table (plan 4.1). The styles describe what the
 * engines really do (plan 2.3), so a player can recognise the difference while playing.
 */
export interface Persona {
  readonly id: Difficulty
  /** Position in the picker, shown as "01". */
  readonly number: string
  /** The tier, as the picker and the Play button call it. */
  readonly tier: string
  /** The name the rival goes by at the table. */
  readonly name: string
  /** One line on how it plays. */
  readonly style: string
  /** A sentence of colour for the picker. */
  readonly detail: string
  /** A light colour for the crest. Every crest is drawn with dark ink on it, so each stays above 4.5:1. */
  readonly accent: string
}

export const PERSONAS: readonly Persona[] = [
  {
    id: 'beginner',
    number: '01',
    tier: 'Beginner',
    name: 'Pip',
    style: 'Throws away high cards',
    detail: 'Aims near the prize, but often wastes a big card on a small one.',
    accent: '#a9d6a3',
  },
  {
    id: 'casual',
    number: '02',
    tier: 'Casual',
    name: 'Juno',
    style: 'Half sloppy, half sharp',
    detail: 'Plays sensible hands, then drifts. Good for relaxed games.',
    accent: '#ecc872',
  },
  {
    id: 'skilled',
    number: '03',
    tier: 'Skilled',
    name: 'Mara',
    style: 'Mirrors the prize, precisely',
    detail: 'Matches each prize closely and rarely wastes a card.',
    accent: '#86c8d8',
  },
  {
    id: 'expert',
    number: '04',
    tier: 'Expert',
    name: 'Sable',
    style: 'Reads you and punishes it',
    detail: 'Searches every bid and learns your habits, within a safe margin.',
    accent: '#e8998a',
  },
]

export function personaFor(difficulty: Difficulty): Persona {
  return PERSONAS.find((persona) => persona.id === difficulty) ?? PERSONAS[0]
}
