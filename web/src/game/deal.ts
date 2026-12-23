import { STANDARD_RULES, type MatchRules } from '../net/protocol'
import { FULL_DECK, isDeckSize, STANDARD_ORDER, STANDARD_TIES, type DeckSize, type Difficulty, type MatchState, type PrizeOrder, type TieRule } from './engine'

/**
 * Which deal to play: a challenge or a rematch. Without a seed, the match is dealt at random. A deal
 * with a seed is a full standard game unless it names a quick game's `deckSize`, a `tieRule` or a
 * `prizeOrder`; one without a seed takes the home screen's choices unless it names them.
 */
export interface Deal {
  readonly seed?: number
  readonly tier?: Difficulty
  /** The date key, when this is the day's daily deal. */
  readonly daily?: string
  readonly deckSize?: DeckSize
  readonly tieRule?: TieRule
  readonly prizeOrder?: PrizeOrder
}

export function deckOf(state: MatchState): DeckSize {
  return isDeckSize(state.deckSize) ? state.deckSize : FULL_DECK
}

/** A match's rules, with the standard ones filled in. */
export function rulesOf(state: MatchState): MatchRules {
  return { deckSize: deckOf(state), tieRule: state.tieRule ?? STANDARD_TIES, prizeOrder: state.prizeOrder ?? STANDARD_ORDER }
}

/** The full game with the standard rules: the only one Echo plays, and the only one that counts in the record. */
export function isStandard({ deckSize, tieRule, prizeOrder }: MatchRules): boolean {
  return deckSize === FULL_DECK && tieRule === STANDARD_TIES && prizeOrder === STANDARD_ORDER
}

/** The rules a deal has to name, because they aren't the standard ones. */
export function namedRules({ deckSize, tieRule, prizeOrder }: MatchRules): Pick<Deal, 'deckSize' | 'tieRule' | 'prizeOrder'> {
  return {
    ...(deckSize === FULL_DECK ? {} : { deckSize }),
    ...(tieRule === STANDARD_TIES ? {} : { tieRule }),
    ...(prizeOrder === STANDARD_ORDER ? {} : { prizeOrder }),
  }
}

/** The rules a new match is dealt with, given the ones picked on the home screen. */
export function dealtRules(deal: Deal | undefined, picked: MatchRules): MatchRules {
  const base = deal?.seed === undefined ? picked : STANDARD_RULES
  return { deckSize: deal?.deckSize ?? base.deckSize, tieRule: deal?.tieRule ?? base.tieRule, prizeOrder: deal?.prizeOrder ?? base.prizeOrder }
}
