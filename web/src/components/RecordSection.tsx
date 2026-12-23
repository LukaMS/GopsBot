import { useMemo } from 'react'
import { achievementStatus } from '../game/achievements'
import { FULL_DECK } from '../game/engine'
import { friendRows } from '../game/friends'
import type { Tendencies } from '../game/habits'
import { personaFor } from '../game/personas'
import { estimateRating } from '../game/rating'
import { recordStats } from '../game/stats'
import { fullGames, isFullGame, type PlayerData } from '../game/storage'
import { AchievementList } from './AchievementList'
import { FriendsRecord } from './FriendsRecord'
import { HabitsCard } from './HabitsCard'
import { RatingCard } from './RatingCard'
import { RivalTable, Streaks } from './RecordDetail'

interface RecordSectionProps {
  readonly data: PlayerData
  readonly today: string
  readonly habits: { readonly matches: number; readonly summary: Tendencies }
  /** Offers to erase everything, once there is something to erase. */
  readonly onReset?: () => void
  readonly busy: boolean
}

const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`

/** What the games outside the main record are: quick games, ties-discard games, open-order games, or a mix. */
function variantLabel(matches: PlayerData['matches']): string {
  const kinds = [
    matches.some((item) => (item.deckSize ?? FULL_DECK) !== FULL_DECK) && 'quick',
    matches.some((item) => item.tieRule === 'discard') && 'ties-discard',
    matches.some((item) => item.prizeOrder === 'open') && 'open-order',
  ].filter((kind): kind is string => Boolean(kind))
  const listed = kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} and ${kinds.at(-1)}` : kinds[0] ?? 'quick'
  return `${listed.charAt(0).toUpperCase()}${listed.slice(1)} games`
}

/**
 * The home page's record. The totals, rating, achievements and Echo's lessons are calibrated on the
 * full game, so the other games and the friends' matches get lines of their own.
 */
export function RecordSection({ data, today, habits, onReset, busy }: RecordSectionProps) {
  const full = useMemo(() => fullGames(data.matches), [data])
  const totals = useMemo(() => recordStats(full), [full])
  const others = useMemo(() => data.matches.filter((item) => !isFullGame(item)), [data])
  const otherTotals = useMemo(() => recordStats(others), [others])
  const rating = useMemo(() => estimateRating(full), [full])
  const friends = useMemo(() => friendRows(data.friendMatches), [data])
  const achievements = useMemo(() => achievementStatus({ ...data, matches: full, today }), [data, full, today])
  const played = data.matches.length + data.friendMatches.length

  return (
    <section className="record-section" id="statistics" aria-labelledby="record-title">
      <div className="record-copy">
        <p className="eyebrow">Your record</p>
        <h2 id="record-title">{played === 0 ? 'No matches yet.' : `${count(played, 'match', 'matches')} played.`}</h2>
        <p>{played === 0 ? 'Finish a match and your results, rating and achievements appear here. They’re kept in this browser only.' : 'Kept in this browser only. There’s no account and no tracking.'}</p>
      </div>
      {totals.games > 0 && (
        <dl className="record-grid">
          <div><dt>Wins</dt><dd>{totals.wins}</dd></div>
          <div><dt>Losses</dt><dd>{totals.losses}{totals.forfeits > 0 && <small>{totals.forfeits} resigned</small>}</dd></div>
          <div><dt>Draws</dt><dd>{totals.draws}</dd></div>
          <div><dt>Win rate</dt><dd>{totals.winRate === null ? '—' : `${Math.round(totals.winRate * 100)}%`}</dd></div>
        </dl>
      )}
      {otherTotals.games > 0 && (
        <p className="quick-record">
          <strong>{variantLabel(others)}:</strong> {count(otherTotals.wins, 'win', 'wins')}, {count(otherTotals.losses, 'loss', 'losses')}, {count(otherTotals.draws, 'draw', 'draws')}.
          {' '}Only full games with the standard rules count toward your totals, rating and achievements.
        </p>
      )}
      {totals.games > 0 && (
        <>
          <div className="record-pair">
            <RatingCard rating={rating} matches={totals.games} />
            <Streaks stats={totals} />
          </div>
          <div className="record-pair">
            <RivalTable stats={totals} />
            <HabitsCard tendencies={habits.summary} matches={habits.matches} rivalName={personaFor('adaptive').name} />
          </div>
        </>
      )}
      {friends.length > 0 && <FriendsRecord friends={friends} />}
      {totals.games > 0 && <AchievementList achievements={achievements} />}
      {onReset && <div className="record-reset"><button className="reset-button" type="button" onClick={onReset} disabled={busy}>Erase all data</button></div>}
    </section>
  )
}
