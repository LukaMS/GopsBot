import type { DeckSize, PrizeOrder, TieRule } from './engine'

/** The rules a match can be played under, as the pickers name them: on the home screen and in a friend's lobby. */

/** The game lengths on offer (plan 6.7): the full game and two quick ones, each with its own tiers. */
export const GAME_LENGTHS: readonly { readonly deckSize: DeckSize; readonly name: string }[] = [
  { deckSize: 13, name: 'Full game' },
  { deckSize: 9, name: 'Quick' },
  { deckSize: 7, name: 'Sprint' },
]

/** The tie rules on offer (plan 6.7). Under "ties discard" each length has its own Expert. */
export const TIE_CHOICES: readonly { readonly tieRule: TieRule; readonly name: string; readonly detail: string }[] = [
  { tieRule: 'carry', name: 'Ties carry', detail: 'A tied prize joins the next' },
  { tieRule: 'discard', name: 'Ties discard', detail: 'A tied prize is lost' },
]

/** Whether the prize order is face up (plan 6.7, open hand). Open-hand games have their own Experts. */
export const ORDER_CHOICES: readonly { readonly prizeOrder: PrizeOrder; readonly name: string; readonly detail: string }[] = [
  { prizeOrder: 'hidden', name: 'Hidden order', detail: 'Turned up one by one' },
  { prizeOrder: 'open', name: 'Open hand', detail: 'All face up from the start' },
]
