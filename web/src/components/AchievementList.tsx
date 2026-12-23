import type { AchievementStatus } from '../game/achievements'

function earnedDate(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Earned' : `Earned ${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`
}

/** Every achievement, earned or still locked (plan 6.9). The status is written out, not shown by colour alone. */
export function AchievementList({ achievements }: { achievements: readonly AchievementStatus[] }) {
  const earned = achievements.filter((item) => item.earned).length
  return (
    <div className="achievements" data-testid="achievements">
      <p className="record-label">Achievements · {earned} of {achievements.length}</p>
      <ul className="achievement-list">
        {achievements.map((item) => (
          <li key={item.id} className={item.earned ? 'achievement earned' : 'achievement'}>
            <span className="achievement-mark" aria-hidden="true">{item.earned ? '✓' : '○'}</span>
            <div className="achievement-copy">
              <p className="achievement-title">{item.title}</p>
              <p className="achievement-note">{item.description}</p>
            </div>
            {/* Without a date, the mark says it to those who see it. */}
            <span className={item.earned && item.earnedAt ? 'achievement-status' : 'sr-only'}>
              {item.earned ? (item.earnedAt ? earnedDate(item.earnedAt) : 'Earned') : 'Locked'}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The achievements a finished match just earned, on the results card (plan 6.10). */
export function MatchUnlocks({ unlocks }: { unlocks: readonly AchievementStatus[] }) {
  const heading = unlocks.length === 1 ? 'Achievement unlocked' : `${unlocks.length} achievements unlocked`
  return (
    <section className="match-unlocks" aria-labelledby="match-unlocks-title" data-testid="match-unlocks">
      <h2 id="match-unlocks-title" className="eyebrow">{heading}</h2>
      <ul>
        {unlocks.map((item) => (
          <li key={item.id}>
            <span className="achievement-mark" aria-hidden="true">✓</span>
            <div className="achievement-copy">
              <p className="achievement-title">{item.title}</p>
              <p className="achievement-note">{item.description}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
