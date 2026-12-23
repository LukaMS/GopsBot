import { personaFor } from '../game/personas'
import { FORM_LENGTH, RIVALS, type Outcome, type RecordStats, type Tally } from '../game/stats'

const LETTER: Record<Outcome, string> = { win: 'W', loss: 'L', draw: 'D' }
const WORD: Record<Outcome, string> = { win: 'Won', loss: 'Lost', draw: 'Drawn' }
const NOUNS: Record<Outcome, readonly [string, string]> = { win: ['win', 'wins'], loss: ['loss', 'losses'], draw: ['draw', 'draws'] }

function percent(value: number | null): string {
  return value === null ? '—' : `${Math.round(value * 100)}%`
}

function streakText(stats: RecordStats): string {
  if (!stats.current) return 'No matches yet'
  const { outcome, length } = stats.current
  return length === 1 ? `1 ${NOUNS[outcome][0]}` : `${length} ${NOUNS[outcome][1]} in a row`
}

/** The current and the best streak, and the last few results. */
export function Streaks({ stats }: { readonly stats: RecordStats }) {
  const form = stats.form
  return (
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
        <p className="record-label">{form.length === FORM_LENGTH ? `Last ${form.length} matches` : 'Latest matches'} · {form.filter((outcome) => outcome === 'win').length} won</p>
        <ol className="form-strip" aria-label="Latest results, newest first">
          {form.map((outcome, index) => (
            <li key={index} className={`form-chip ${outcome}`} aria-label={WORD[outcome]}>{LETTER[outcome]}</li>
          ))}
        </ol>
      </div>
    </div>
  )
}

function TierRow({ id, tally }: { readonly id: (typeof RIVALS)[number]; readonly tally: Tally }) {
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
        {tally.forfeits > 0 && <small>{tally.forfeits} resigned</small>}
      </td>
      <td>{tally.draws}</td>
      <td>{percent(tally.winRate)}</td>
    </tr>
  )
}

/** The record against each rival. Echo gets a row once it has been played. */
export function RivalTable({ stats }: { readonly stats: RecordStats }) {
  return (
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
  )
}
