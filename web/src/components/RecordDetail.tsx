import { AchievementList } from './AchievementList'
import { RatingCard } from './RatingCard'
import type { AchievementStatus } from '../game/achievements'
import type { Rating } from '../game/rating'
import { personaFor } from '../game/personas'
import { FORM_LENGTH, RIVALS, type Outcome, type RecordStats, type Tally } from '../game/stats'

const LETTER: Record<Outcome, string> = { win: 'W', loss: 'L', draw: 'D' }
const WORD: Record<Outcome, string> = { win: 'Won', loss: 'Lost', draw: 'Drawn' }
const NOUN: Record<Outcome, string> = { win: 'win', loss: 'loss', draw: 'draw' }

function percent(value: number | null): string {
  return value === null ? '—' : `${Math.round(value * 100)}%`
}

function streakText(stats: RecordStats): string {
  if (!stats.current) return 'No matches yet'
  const { outcome, length } = stats.current
  return `${length} ${NOUN[outcome]}${length === 1 ? '' : 's'} in a row`
}

function TierRow({ id, tally }: { id: (typeof RIVALS)[number]; tally: Tally }) {
  const persona = personaFor(id)
  return (
    <tr>
      <th scope="row">
        <span className="tier-name">{persona.name}</span>
        <span className="tier-level">{persona.tier}</span>
      </th>
      <td>{tally.games}</td>
      <td>{tally.wins}</td>
      <td>
        {tally.losses}
        {tally.forfeits > 0 && <small>incl. {tally.forfeits} {tally.forfeits === 1 ? 'forfeit' : 'forfeits'}</small>}
      </td>
      <td>{tally.draws}</td>
      <td>{percent(tally.winRate)}</td>
    </tr>
  )
}

/** Streaks, the last few results and the breakdown by rival. Only shown once there is a match. */
export function RecordDetail({ stats, rating, achievements }: { stats: RecordStats; rating: Rating | null; achievements: readonly AchievementStatus[] }) {
  const form = stats.form
  return (
    <div className="record-detail">
      <RatingCard rating={rating} matches={stats.games} />
      <AchievementList achievements={achievements} />
      <div className="record-streaks">
        <div>
          <p className="record-label">Current streak</p>
          <p className="record-value">{streakText(stats)}</p>
        </div>
        <div>
          <p className="record-label">Best win streak</p>
          <p className="record-value">{stats.bestWinStreak === 0 ? 'None yet' : `${stats.bestWinStreak} in a row`}</p>
        </div>
        <div className="record-form">
          <p className="record-label">Last {form.length} · {form.filter((outcome) => outcome === 'win').length} won</p>
          <ol className="form-strip" aria-label={`Last ${form.length} results, newest first`}>
            {form.map((outcome, index) => (
              <li key={index} className={`form-chip ${outcome}`} aria-label={WORD[outcome]}>{LETTER[outcome]}</li>
            ))}
          </ol>
          {form.length < FORM_LENGTH && <p className="record-note">Play {FORM_LENGTH} matches to fill the strip.</p>}
        </div>
      </div>
      <div className="tier-scroll">
      <table className="tier-table">
        <caption>By rival</caption>
        <thead>
          <tr>
            <th scope="col">Rival</th>
            <th scope="col">Played</th>
            <th scope="col">Won</th>
            <th scope="col">Lost</th>
            <th scope="col">Drawn</th>
            <th scope="col">Win rate</th>
          </tr>
        </thead>
        <tbody>
          {RIVALS.filter((id) => id !== 'adaptive' || stats.byTier[id].games > 0).map((id) => <TierRow key={id} id={id} tally={stats.byTier[id]} />)}
        </tbody>
      </table>
      </div>
    </div>
  )
}
