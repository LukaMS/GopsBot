/**
 * The words of the coach's review (plan 6.14): why a bid cost what it did, in terms of what the
 * rival was bidding in that round. Everything here is read off the rival's replayed mix (`RivalRead`
 * in `review.ts`), after the match; nothing is said about a rival during play.
 */
import type { Rank } from './engine'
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
 * mix): the cost and best play's bids, as before plan 6.14.
 */
export function explainBid(review: RoundReview, rivalName: string, label: Label): string {
  const opening = `You bid ${label(review.bid)} on ${prizeText(review, label)}`
  if (review.versus !== 'rival' || !review.read) {
    const lead = review.direction === 'low' ? 'Too low: ' : review.direction === 'high' ? 'Too high: ' : ''
    return `${opening}, giving away ${lossText(review.loss)} of your win chance. ${lead}best play bids ${listCards(review.better.map(label))} here.`
  }
  const sound = review.grade === 'missed'
  const cost = sound
    ? `That left ${lossText(review.loss)} of your win chance on the table. Against perfect play the bid was sound.`
    : review.perfectLoss >= 0.01
      ? `That gave away ${lossText(review.loss)} of your win chance against ${rivalName}, and ${lossText(review.perfectLoss)} against perfect play.`
      : `That gave away ${lossText(review.loss)} of your win chance against ${rivalName}.`
  return `${opening}. ${rivalSentence(review, rivalName, label)} ${oddsSentence(review, label)} ${cost}`
}
