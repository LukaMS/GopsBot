import { describe, expect, it } from 'vitest'
import { coachTip } from '../game/coach'

describe('coach tips', () => {
  it('has a tip for each of the first three rounds and none after', () => {
    expect([1, 2, 3].map((round) => coachTip(round, 'K', 'Pip')?.title)).toEqual(['Round 1.', 'Round 2.', 'Round 3.'])
    expect(coachTip(1, 'K', 'Pip')?.body).toContain('to bid for the K. Yours and Pip’s turn over together')
    expect(coachTip(4, 'K', 'Pip')).toBeNull()
  })
})
