export interface CoachTip {
  readonly title: string
  readonly body: string
}

/** Tips for the guided first match; there is one for each of the first three rounds. */
export function coachTip(round: number, prizeLabel: string): CoachTip | null {
  if (round === 1) {
    return {
      title: 'Round 1.',
      body: `The prize is ${prizeLabel}. You and the bot each pick one card from your hand and they flip together. The higher card wins the prize's points. Both cards are then used up.`,
    }
  }
  if (round === 2) {
    return {
      title: 'Round 2.',
      body: 'Every card is played once. Spend your high cards on big prizes and let small prizes go cheaply. The bot\'s hand and the ledger show what is left.',
    }
  }
  if (round === 3) {
    return {
      title: 'Round 3.',
      body: 'If both bids match, nobody scores and the prize carries into the next round. The first to 46 of the 91 points wins.',
    }
  }
  return null
}
