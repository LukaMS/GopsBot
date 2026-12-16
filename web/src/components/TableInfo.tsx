import { deckRanks, FULL_DECK, type Rank, type TieRule } from '../game/engine'
import { useRankLabel } from './cardLabels'
import type { PrizeStatus } from '../game/table'

interface BotHandProps {
  readonly remaining: readonly Rank[]
  /** The card the bot just revealed, highlighted while the round resolves. */
  readonly justPlayed?: Rank | null
  /** Cards in the deal: 13, or a quick game's 9 or 7. */
  readonly deckSize?: number
}

/** The bot's bids in fixed rank order: played cards are public, so they fade to outlines. */
export function BotHand({ remaining, justPlayed = null, deckSize = FULL_DECK }: BotHandProps) {
  const rankLabel = useRankLabel()
  const held = new Set(remaining)
  const summary = remaining.length ? remaining.map(rankLabel).join(', ') : 'none'
  return (
    <div className="bot-hand" role="img" aria-label={`Bot's remaining cards: ${summary}`}>
      {deckRanks(deckSize).map((rank) => (
        <span
          key={rank}
          className={`hand-slot ${held.has(rank) ? 'held' : 'played'} ${rank === justPlayed ? 'just-played' : ''}`}
          aria-hidden="true"
        >
          {rankLabel(rank)}
        </span>
      ))}
    </div>
  )
}

const PRIZE_STATUS_LABEL: Record<PrizeStatus, string> = {
  upcoming: 'still to come',
  current: 'on the table',
  carried: 'in the carried pot',
  human: 'won by you',
  bot: 'won by the bot',
  unclaimed: 'left unclaimed',
  discarded: 'discarded after a tie',
}

function prizeStatusLabel(status: PrizeStatus, names?: { readonly human: string; readonly bot: string }): string {
  if (!names) return PRIZE_STATUS_LABEL[status]
  if (status === 'human') return `won by ${names.human}`
  if (status === 'bot') return `won by ${names.bot}`
  return PRIZE_STATUS_LABEL[status]
}

interface PrizeStripProps {
  readonly statuses: ReadonlyMap<Rank, PrizeStatus>
  /** Who the two sides are; the game says You and Bot, watch mode names both players. */
  readonly names?: { readonly human: string; readonly bot: string }
  /** The deal's tie rule: the legend names the dashed slots "Carried" or "Discarded". */
  readonly ties?: TieRule
}

/** Every prize of the deal in rank order: filled if you took one, outlined if the bot did, dashed while carried. */
export function PrizeStrip({ statuses, names, ties = 'carry' }: PrizeStripProps) {
  const rankLabel = useRankLabel()
  // The statuses hold exactly the deal's prizes, in rank order (see `prizeStatuses`).
  const ranks = [...statuses.keys()].sort((a, b) => a - b)
  const upcoming = ranks.filter((rank) => statuses.get(rank) === 'upcoming')
  const upcomingPoints = upcoming.reduce((sum, rank) => sum + rank, 0)
  return (
    <div className="prize-strip">
      <ol aria-label="Prize cards">
        {ranks.map((rank) => {
          const status = statuses.get(rank) ?? 'upcoming'
          return (
            <li key={rank} className={`prize-slot ${status}`}>
              <span aria-hidden="true">{rankLabel(rank)}</span>
              <span className="sr-only">{`${rankLabel(rank)} of diamonds, ${prizeStatusLabel(status, names)}`}</span>
            </li>
          )
        })}
      </ol>
      <p className="prize-legend">
        <span className="legend human">{names?.human ?? 'You'}</span>
        <span className="legend bot">{names?.bot ?? 'Bot'}</span>
        {ties === 'discard' ? <span className="legend discarded">Discarded</span> : <span className="legend carried">Carried</span>}
        <span className="legend-upcoming">{upcoming.length ? `${upcoming.length} to come · ${upcomingPoints} pts` : 'No prizes left to deal'}</span>
      </p>
    </div>
  )
}
