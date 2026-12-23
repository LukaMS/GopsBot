/**
 * The words of the coach's review (plans 6.14 and 6.15): why a bid cost what it did, in terms of
 * what the rival was bidding in that round; how much choice a round offered; and what the rival's
 * model made of the player. Everything here is read off the rival's replay (`RivalRead` in
 * `review.ts`, `PlayerRead` in `readability.ts`), after the match; nothing is said about a rival
 * during play.
 */
import type { Rank } from './engine'
import { READ_SHARE, type PlayerRead, type ReadKind } from './readability'
import type { RoundReview } from './review'

type Label = (rank: Rank) => string

/** A share of a win chance, in words: "under 1%" or "about 14%". */
export function lossText(loss: number): string {
  const points = loss * 100
  return points < 1 ? 'under 1%' : `about ${Math.round(points)}%`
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
  return review.pot > review.prize ? `the ${label(review.prize)} prize (a pot of ${review.pot})` : `the ${label(review.prize)} prize`
}

/** What the rival was likely to bid, or that it could have been almost anything. */
function rivalSentence(review: RoundReview, rival: string, label: Label): string {
  const likely = review.read!.likely
  const share = likely.reduce((sum, option) => sum + option.share, 0)
  if (likely.length === 1 && share >= 0.85) return `${rival} almost always bids ${label(likely[0].rank)} here.`
  // Named lowest card first, which reads more easily than likeliest first.
  const named = likely.map((option) => option.rank).sort((a, b) => a - b)
  if (likely.length > 0 && share >= 0.5) return `${rival} mostly bids ${listCards(named.map(label))} here.`
  return `${rival}’s bid is hard to call here.`
}

/** How the bid and the best reply fare for the pot against the rival's mix. */
function oddsSentence(review: RoundReview, label: Label): string {
  const read = review.read!
  const bid = label(review.bid)
  const reply = label(read.reply)
  const mine = oddsText(read.bidTakes)
  const theirs = oddsText(read.replyTakes)
  const tie = read.bidTies >= 0.2 ? ` and ties ${oddsText(read.bidTies)}` : ''
  if (read.reply === review.bid) return `Your ${bid} takes the pot ${mine}${tie}.`
  const better = aCard(reply).replace(/^a/, 'A')
  if (read.reply < review.bid) {
    // The cheaper card was the better trade: it wins about as often, or the big card is worth more later.
    if (read.replyTakes >= read.bidTakes - 0.15) return `${better} takes the pot ${theirs} as well, and keeps the ${bid} for later.`
    return `Your ${bid} takes the pot ${mine} and ${aCard(reply)} ${theirs}, but the ${bid} is worth more on a later prize.`
  }
  if (mine === theirs) return `Your ${bid} and ${aCard(reply)} take this pot about as often (${mine}); the ${reply} leaves you the better hand for the prizes still to come.`
  return `${better} takes the pot ${theirs}; your ${bid} ${mine}${tie}.`
}

/**
 * Why a bid cost what it did. Against the rival's mix: what the rival was bidding, how the bid and
 * the best reply fare for the pot, and the cost on both measures. Against perfect play (no known
 * mix): the cost and best play's bids, as before plan 6.14. `bidder` names a friend whose bid it was
 * (plan P7.6), which is always graded against perfect play; without one, it was the player's.
 */
export function explainBid(review: RoundReview, rivalName: string, label: Label, bidder?: string): string {
  const opening = `${bidder ?? 'You'} bid ${label(review.bid)} on ${prizeText(review, label)}`
  if (review.versus !== 'rival' || !review.read) {
    const lead = review.direction === 'low' ? 'Too low: ' : review.direction === 'high' ? 'Too high: ' : ''
    return `${opening}, giving away ${lossText(review.loss)} of ${bidder ? 'their' : 'your'} win chance. ${lead}best play bids ${listCards(review.better.map(label))} here.`
  }
  const sound = review.grade === 'missed'
  const cost = sound
    ? `That left ${lossText(review.loss)} of your win chance on the table. Against perfect play the bid was sound.`
    : review.perfectLoss >= 0.01
      ? `That gave away ${lossText(review.loss)} of your win chance against ${rivalName}, and ${lossText(review.perfectLoss)} against perfect play.`
      : `That gave away ${lossText(review.loss)} of your win chance against ${rivalName}.`
  return `${opening}. ${rivalSentence(review, rivalName, label)} ${oddsSentence(review, label)} ${cost}`
}

/** How much choice a round offered, for the round table: "9 of 11 cards fine". */
export function choiceText(review: RoundReview): string {
  return review.fine === review.options ? `all ${review.options} cards fine` : `${review.fine} of ${review.options} cards fine`
}

const SURE = `${Math.round(READ_SHARE * 100)}%`

/** What the model took the player for, as the end of "sure …". */
const READ_AS: Record<ReadKind, string> = {
  matcher: 'that your bids follow the prize',
  random: 'that your card has no link to the prize',
  balanced: 'that you were bidding the balanced mix perfect play uses',
  habit: 'that you were bidding as in your earlier matches',
}

/** A share as a whole percent, never rounded up to a certainty the model didn't have. */
function sureText(share: number): string {
  return share >= 0.995 ? 'over 99%' : `${Math.round(share * 100)}%`
}

/** The one plain count from the player's own bids: how many were within one of the prize. */
function nearPrizeText(read: PlayerRead): string {
  if (read.bids === 0) return ''
  const count = read.nearPrize === read.bids ? (read.bids === 1 ? 'it was' : `all ${read.bids} were`) : read.nearPrize === 0 ? 'none were' : read.nearPrize === 1 ? '1 was' : `${read.nearPrize} were`
  return ` Of your ${read.bids} ${read.bids === 1 ? 'bid' : 'bids'} with a choice of card, ${count} within one of the prize.`
}

/** "your first bid" or "your first 3 bids". */
function firstBids(count: number): string {
  return count === 1 ? 'your first bid' : `your first ${count} bids`
}

/**
 * How readable the player was against a rival that keeps a model of them (the Expert and Echo):
 * a headline, then what the model held, one plain count from the player's own bids, and what the
 * read meant for the rest of the review.
 */
export function readabilityText(read: PlayerRead, rivalName: string): { headline: string; detail: string } {
  const near = nearPrizeText(read)
  const keeps = `${rivalName} keeps a running guess at how you bid.`
  if (read.kind === null || read.round === null) {
    return {
      headline: `${rivalName} never settled on a read of you.`,
      detail: `${keeps} It never stayed at least ${SURE} sure of one way of bidding; its best guess at the end, at ${sureText(read.share)}, was ${READ_AS[read.leaning]}.${near}`,
    }
  }
  const settled = read.round === 1
    ? `It came into the match at least ${SURE} sure ${READ_AS[read.kind]}, from the matches it has studied,`
    : `After ${firstBids(read.round - 1)} it was at least ${SURE} sure ${READ_AS[read.kind]},`
  const held = `${settled} and it ended the match ${sureText(read.share)} sure.`
  const when = read.round === 1 ? 'from the first bid' : `by round ${read.round}`
  if (read.kind === 'balanced') {
    return {
      headline: `${rivalName} found no habit to use.`,
      detail: `${keeps} ${held} Balanced play gives it nothing to aim at.${near}`,
    }
  }
  if (read.kind === 'random') {
    return {
      headline: `${rivalName} read your bids as random ${when}.`,
      detail: `${keeps} ${held}${near} From then on ${rivalName} bid as against a card picked without looking at the prize.`,
    }
  }
  const headline = read.kind === 'matcher' ? `${rivalName} read you as a prize-matcher ${when}.` : `${rivalName} recognised your bidding ${when}.`
  return {
    headline,
    detail: `${keeps} ${held}${near} From then on ${rivalName} bid against that habit, so some of the better bids the coach names were only there because ${rivalName} expected yours.`,
  }
}
