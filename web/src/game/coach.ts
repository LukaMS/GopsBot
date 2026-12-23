export interface CoachTip {
  readonly title: string
  readonly body: string
}

/** Tips for the guided first match; there is one for each of the first three rounds. */
export function coachTip(round: number, prizeLabel: string, rivalName: string): CoachTip | null {
  if (round === 1) {
    return {
      title: 'Round 1.',
      body: `Pick a card to bid for the ${prizeLabel}. Yours and ${rivalName}’s turn over together, and the higher one takes the points. Then both cards are gone.`,
    }
  }
  if (round === 2) {
    return {
      title: 'Round 2.',
      body: 'You can play each card once. Save the high ones for big prizes, and lose the small prizes cheaply. The ledger lists every card played so far.',
    }
  }
  if (round === 3) {
    return {
      title: 'Round 3.',
      body: 'If the bids are equal, nobody scores and the prize joins the next one. There are 91 points in all, so 46 win the match.',
    }
  }
  return null
}
