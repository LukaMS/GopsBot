/**
 * Watch mode (plan 6.6): two bots play each other while plain-language commentary explains each
 * round. In a watched match the left player takes the engine's `human` seat and the right player
 * the `bot` seat, so the existing match state, rules and recap code are reused unchanged.
 */
import { rankLabel, type CardLabelStyle, type Difficulty, type MatchState, type Rank, type RoundResult } from './engine'
import { personaFor } from './personas'
import { matchOutlook, pointsInPlay } from './table'

export type Seat = 'left' | 'right'

export interface SeatNames {
  readonly left: string
  readonly right: string
}

/** What a bot sees: the same table with the two sides swapped, so the left player can use a bot engine too. */
export function swapSides(state: MatchState): MatchState {
  return {
    ...state,
    remainingHumanBids: state.remainingBotBids,
    remainingBotBids: state.remainingHumanBids,
    humanScore: state.botScore,
    botScore: state.humanScore,
  }
}

/** Display names; two players of the same tier are told apart by their side of the table. */
export function seatNames(left: Difficulty, right: Difficulty): SeatNames {
  const leftName = personaFor(left).name
  const rightName = personaFor(right).name
  return leftName === rightName ? { left: `${leftName} (left)`, right: `${rightName} (right)` } : { left: leftName, right: rightName }
}

/** A prize this big (10 or more) is worth fighting for; one this small (4 or less) is not. */
const BIG_PRIZE = 10
const SMALL_POT = 6
const BIG_POT = 9
const HIGH_CARD = 10
/** A winner who beat the other card by at least this many ranks "spent more than it needed to". */
const OVERPAY_GAP = 4
/** A bid this low on a big pot is giving the pot up. */
const DUCK_BID = 3

/** How many cards of 10 or higher a hand holds. */
function highCards(hand: readonly Rank[]): number {
  return hand.filter((rank) => rank >= HIGH_CARD).length
}

function outlookOwner(state: Pick<MatchState, 'humanScore' | 'botScore'>): Seat | null {
  const outlook = matchOutlook(state.humanScore, state.botScore)
  return outlook === 'human-clinched' ? 'left' : outlook === 'bot-clinched' ? 'right' : null
}

function leader(humanScore: number, botScore: number): Seat | null {
  return humanScore === botScore ? null : humanScore > botScore ? 'left' : 'right'
}

function points(count: number): string {
  return `${count} ${count === 1 ? 'point' : 'points'}`
}

function holdings(hand: readonly Rank[], bid: Rank): Rank[] {
  return hand.filter((rank) => rank !== bid)
}

/**
 * Commentary for one round, from the state before it and its result: a headline, then up to two
 * observations that say why the round mattered. It describes what happened and why it matters,
 * never what a player should have done, so it is safe to show for any tier.
 */
export function commentRound(before: MatchState, result: RoundResult, names: SeatNames, labels: CardLabelStyle = 'faces'): string[] {
  const label = (rank: Rank) => rankLabel(rank, labels)
  const lines: string[] = []
  const leftHand = holdings(before.remainingHumanBids, result.humanBid)
  const rightHand = holdings(before.remainingBotBids, result.botBid)

  if (result.winner === 'tie') {
    lines.push(`Both play ${label(result.humanBid)}, so nobody scores. The ${result.potValue}-point pot carries to the next round.`)
  } else {
    const seat: Seat = result.winner === 'human' ? 'left' : 'right'
    const winnerBid = seat === 'left' ? result.humanBid : result.botBid
    const loserBid = seat === 'left' ? result.botBid : result.humanBid
    const loser: Seat = seat === 'left' ? 'right' : 'left'
    lines.push(`${names[seat]} wins ${points(result.awarded)} with ${label(winnerBid)} over ${label(loserBid)}.`)

    // The notes below are in order of priority; only the first two that apply are shown.
    const notes: string[] = []
    const clinch = outlookOwner(result)
    const pointsLeft = pointsInPlay(result.humanScore, result.botScore)
    // With nothing left to play for, "clinched" is just "finished".
    if (clinch && !outlookOwner(before) && pointsLeft > 0) {
      notes.push(`${names[clinch]} has clinched the match: the lead is bigger than the ${points(pointsLeft)} still in play.`)
    }
    const nowLeading = leader(result.humanScore, result.botScore)
    // Only a swing counts: taking a first lead from 0–0 or from level scores is not news.
    const wasLeading = leader(before.humanScore, before.botScore)
    if (nowLeading && wasLeading && nowLeading !== wasLeading && !clinch) {
      const own = nowLeading === 'left' ? result.humanScore : result.botScore
      const other = nowLeading === 'left' ? result.botScore : result.humanScore
      notes.push(`${names[nowLeading]} takes the lead, ${own}–${other}.`)
    }
    // Neither side chose its card in the last round, so there is nothing to say about the choice.
    const forced = before.remainingHumanBids.length === 1
    if (!forced && winnerBid - loserBid >= OVERPAY_GAP && result.potValue <= SMALL_POT) {
      notes.push(`A big card for a small pot: ${label(winnerBid)} beat ${label(loserBid)} by ${winnerBid - loserBid} ranks, and ${result.potValue} points is not much to show for it.`)
    }
    if (!forced && loserBid <= DUCK_BID && result.potValue >= BIG_POT) {
      notes.push(`${names[loser]} let a ${result.potValue}-point pot go, bidding only ${label(loserBid)} and keeping its stronger cards for later rounds.`)
    }
    if (!forced && winnerBid - loserBid === 1 && result.potValue >= BIG_POT) {
      notes.push(`Just one rank separated the cards, and it was worth ${result.potValue} points.`)
    }
    lines.push(...notes)
  }

  if (result.winner === 'tie') {
    const notes: string[] = []
    if (result.carriedAfter > result.prize) notes.push(`This is a tie on top of a carried pot, so the stakes keep growing: whoever wins next collects ${result.carriedAfter}.`)
    else notes.push(`Ties carry the pot: whoever wins the next round collects ${result.carriedAfter} points instead of just the next prize.`)
    if (result.humanBid >= BIG_PRIZE) notes.push(`Both sides burned a ${label(result.humanBid)} on a draw, which leaves each with one fewer high card.`)
    lines.push(...notes)
  }

  // The closing note about the last cards always makes the cut; the others fill what room is left.
  if (before.remainingHumanBids.length === 1) return [...lines.slice(0, 2), 'Each side had one card left, so the last round was decided by the deal.']
  if (before.remainingHumanBids.length === 2) return [...lines.slice(0, 2), 'One card each remains, so the last round plays itself.']
  if (lines.length < 3) {
    const economy = highCards(leftHand) - highCards(rightHand)
    if (Math.abs(economy) >= 2) lines.push(`${names[economy > 0 ? 'left' : 'right']} still holds ${Math.abs(economy)} more cards of ${HIGH_CARD} or higher for the rounds ahead.`)
  }
  return lines.slice(0, 3)
}

/** The commentary line shown before any bid, as the prize turns up. */
export function introduceRound(state: MatchState, labels: CardLabelStyle = 'faces'): string {
  if (state.phase !== 'awaiting_bid' || state.currentPrize === null) return ''
  const prize = state.currentPrize
  const pot = state.carriedPot + prize
  const label = rankLabel(prize, labels)
  const size = prize >= BIG_PRIZE ? 'a big prize' : prize <= 4 ? 'a small prize' : 'a middling prize'
  return pot > prize ? `Round ${state.round}: ${label} is up, ${size}, with ${state.carriedPot} carried: ${pot} points to win.` : `Round ${state.round}: ${label} is up, ${size}.`
}
