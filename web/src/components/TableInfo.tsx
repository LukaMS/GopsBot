import { deckRanks, FULL_DECK, type Rank, type TieRule } from '../game/engine'
import { useRankLabel } from './cardLabels'
import type { PrizeStatus } from '../game/table'

interface BotHandProps {
  readonly remaining: readonly Rank[]
  /** The card the bot just revealed, highlighted while the round resolves. */
  readonly justPlayed?: Rank | null
  /** Cards in the deal: 13, or a quick game's 9 or 7. */
  readonly deckSize?: number
  /** Whose cards they are: "Bot", or a friend's name. */
  readonly owner?: string
}

/** The bot's bids in fixed rank order: played cards are public, so they fade to outlines. */
export function BotHand({ remaining, justPlayed = null, deckSize = FULL_DECK, owner = 'Bot' }: BotHandProps) {
  const rankLabel = useRankLabel()
  const held = new Set(remaining)
  const summary = remaining.length ? remaining.map(rankLabel).join(', ') : 'none'
  return (
    <div className="bot-hand" role="img" aria-label={`${owner}'s remaining cards: ${summary}`}>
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

/** Who the two sides are. Without `human`, that side is you. */
interface SideNames {
  readonly human?: string
  readonly bot: string
}

function prizeStatusLabel(status: PrizeStatus, names?: SideNames): string {
  if (!names) return PRIZE_STATUS_LABEL[status]
  if (status === 'human') return `won by ${names.human ?? 'you'}`
  if (status === 'bot') return `won by ${names.bot}`
  return PRIZE_STATUS_LABEL[status]
}

interface PrizeStripProps {
  readonly statuses: ReadonlyMap<Rank, PrizeStatus>
  /** The game says You and Bot, a friend match names the friend, and watch mode names both players. */
  readonly names?: SideNames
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

interface PrizeQueueProps {
  /** The face-down prizes in the order they will be dealt (open hand, plan 6.7). */
  readonly order: readonly Rank[]
}

/** Open hand: the prizes still to come, face up in the order they will be dealt, the next one first. */
export function PrizeQueue({ order }: PrizeQueueProps) {
  const rankLabel = useRankLabel()
  const points = order.reduce((sum, rank) => sum + rank, 0)
  return (
    <div className="prize-queue">
      <span className="queue-title" aria-hidden="true">{order.length ? 'Coming up' : 'Last prize'}</span>
      {order.length > 0 && (
        <ol aria-label={`Prizes to come, in order: ${order.map(rankLabel).join(', ')}`}>
          {order.map((rank, index) => (
            <li key={rank} className={`queue-card ${index === 0 ? 'next' : ''}`} aria-hidden="true">{rankLabel(rank)}</li>
          ))}
        </ol>
      )}
      {order.length > 0 && <span className="queue-points" aria-hidden="true">{points} pts</span>}
    </div>
  )
}
