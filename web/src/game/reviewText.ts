/**
 * The words of the coach's review (plan P8.3): what a bid cost and which card was better, where the
 * rival's card could have been guessed, and how easily the player's could be.
 */
import type { Rank } from './engine'
import type { BidError, MissedRead, Pattern, RoundReview } from './review'

type Label = (rank: Rank) => string

/** A chance as a whole percent. It is never called certain when it isn't. */
export function chanceText(chance: number): string {
  if (chance > 0 && chance < 0.01) return 'under 1%'
  if (chance < 1 && chance > 0.99) return 'over 99%'
  return `${Math.round(chance * 100)}%`
}

/** How often something happens, in plain words. */
export function oddsText(chance: number): string {
  if (chance < 0.03) return 'almost never'
  if (chance < 0.15) return 'about one time in ten'
  if (chance < 0.225) return 'about one time in five'
  if (chance < 0.29) return 'about one time in four'
  if (chance < 0.42) return 'about one time in three'
  if (chance < 0.58) return 'about half the time'
  if (chance < 0.71) return 'about two times in three'
  if (chance < 0.775) return 'about three times in four'
  if (chance < 0.85) return 'about four times in five'
  if (chance < 0.97) return 'about nine times in ten'
  return 'almost always'
}

/** A card with its article: "an 8", "an A", "a K". */
export function aCard(name: string): string {
  return `${/^(A|8|11)$/.test(name) ? 'an' : 'a'} ${name}`
}

function listCards(cards: readonly string[]): string {
  if (cards.length <= 1) return cards.join('')
  return `${cards.slice(0, -1).join(', ')} or ${cards[cards.length - 1]}`
}

function prizeText(review: RoundReview, label: Label): string {
  return review.pot > review.prize ? `the ${label(review.prize)} prize (${review.pot} points with the carried pot)` : `the ${label(review.prize)} prize`
}

/** Why the other card was better, as the end of "It …". */
function reason(review: RoundReview & { readonly error: BidError }, label: Label): string {
  const { better, betterTakes, bidTakes } = review.error
  const bid = label(review.bid)
  if (better > review.bid) {
    if (oddsText(betterTakes) === oddsText(bidTakes)) return `takes this prize a little more often, and the ${bid} is worth keeping`
    return `takes this prize ${oddsText(betterTakes)}, the ${bid} ${oddsText(bidTakes)}`
  }
  if (betterTakes >= bidTakes - 0.15) return `takes this prize about as often and saves the ${bid} for later`
  return `takes this prize less often, but the ${bid} is worth more later`
}

/**
 * One error, explained. `rival` is who the bid was made against, `null` for the player, and
 * `bidder` names a friend whose bid it was; without one it was the player's.
 */
export function explainBid(review: RoundReview & { readonly error: BidError }, rival: string | null, label: Label, bidder?: string): string {
  const { better, from, to, expected } = review.error
  const likely = expected.length === 0 ? '' : ` ${rival ?? 'You'} ${rival ? 'was' : 'were'} likely to bid ${listCards(expected.map(label))}.`
  return `${bidder ?? 'You'} bid ${label(review.bid)} on ${prizeText(review, label)}, and ${bidder ? 'their' : 'your'} chance to win went from ${chanceText(from)} to ${chanceText(to)}. ${aCard(label(better)).replace(/^a/, 'A')} was better: it ${reason(review, label)}.${likely}`
}

/** A sound bid where the rival's earlier bids pointed to a better card. */
export function explainRead(review: RoundReview & { readonly missed: MissedRead }, rival: string | null, label: Label, bidder?: string): string {
  const { card, from, to, expected } = review.missed
  return `${rival ?? 'You'} ${rival ? 'was' : 'were'} likely to bid ${label(expected)}. ${aCard(label(card)).replace(/^a/, 'A')} instead of the ${label(review.bid)} would have raised ${bidder ? 'their' : 'your'} chance to win from ${chanceText(from)} to ${chanceText(to)}.`
}

/** How easily the next card could be guessed, and what to do about it. */
export function patternText(pattern: Pattern, bidder?: string): { headline: string; detail: string } {
  const whose = bidder ? 'their' : 'your'
  const count = `Going by the bids before it, ${whose} card could be guessed in ${pattern.guessed} of ${pattern.rounds} rounds`
  if (!pattern.easy) return { headline: `${bidder ? `${bidder} was` : 'You were'} hard to read.`, detail: `${count}.` }
  const near = pattern.nearPrize * 3 >= pattern.bids * 2 ? ` ${pattern.nearPrize === pattern.bids ? `All ${pattern.bids}` : `${pattern.nearPrize} of the ${pattern.bids}`} bids were within one of the prize.` : ''
  const advice = bidder ? '' : near ? ' Now and then, bid well above or below the prize.' : ' It followed the prize too closely: vary your bids more.'
  return { headline: `${bidder ? `${bidder} was` : 'You were'} easy to read.`, detail: `${count}.${near}${advice}` }
}
