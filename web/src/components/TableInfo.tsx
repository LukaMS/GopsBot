import { RANKS, type Rank } from '../game/engine'
import { useRankLabel } from './cardLabels'
import type { PrizeStatus } from '../game/table'

interface BotHandProps {
  readonly remaining: readonly Rank[]
  /** The card the bot just revealed, highlighted while the round resolves. */
  readonly justPlayed?: Rank | null
}

/** The bot's thirteen bids in fixed rank order: played cards are public, so they fade to outlines. */
export function BotHand({ remaining, justPlayed = null }: BotHandProps) {
  const rankLabel = useRankLabel()
  const held = new Set(remaining)
  const summary = remaining.length ? remaining.map(rankLabel).join(', ') : 'none'
  return (
    <div className="bot-hand" role="img" aria-label={`Bot's remaining cards: ${summary}`}>
      {RANKS.map((rank) => (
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
}

interface PrizeStripProps {
  readonly statuses: ReadonlyMap<Rank, PrizeStatus>
}

/** All thirteen prizes in rank order: filled if you took one, outlined if the bot did, dashed while carried. */
export function PrizeStrip({ statuses }: PrizeStripProps) {
  const rankLabel = useRankLabel()
  const upcoming = RANKS.filter((rank) => statuses.get(rank) === 'upcoming')
  const upcomingPoints = upcoming.reduce((sum, rank) => sum + rank, 0)
  return (
    <div className="prize-strip">
      <ol aria-label="Prize cards">
        {RANKS.map((rank) => {
          const status = statuses.get(rank) ?? 'upcoming'
          return (
            <li key={rank} className={`prize-slot ${status}`}>
              <span aria-hidden="true">{rankLabel(rank)}</span>
              <span className="sr-only">{`${rankLabel(rank)} of diamonds, ${PRIZE_STATUS_LABEL[status]}`}</span>
            </li>
          )
        })}
      </ol>
      <p className="prize-legend">
        <span className="legend human">You</span>
        <span className="legend bot">Bot</span>
        <span className="legend carried">Carried</span>
        <span className="legend-upcoming">{upcoming.length ? `${upcoming.length} to come · ${upcomingPoints} pts` : 'No prizes left to deal'}</span>
      </p>
    </div>
  )
}
