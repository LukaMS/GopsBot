import type { AchievementStatus } from '../game/achievements'
import { challengeUrl } from '../game/challenge'
import { dailyLabel, siteLink, type DailyResult } from '../game/daily'
import { deckOf, namedRules, rulesOf, type Deal } from '../game/deal'
import { type CardLabelStyle, type Difficulty, type MatchState } from '../game/engine'
import { personaFor } from '../game/personas'
import { nextTier } from '../game/recap'
import { variantNote } from '../game/ruleChoices'
import { discardedPoints } from '../game/table'
import { MatchUnlocks } from './AchievementList'
import { ChallengeShare } from './ChallengeShare'
import { CoachReview } from './CoachReview'
import { DailyShare } from './DailyDeal'
import { LoadError } from './LoadError'
import { KeyMoments, RoundRecap, ScoreChart } from './MatchRecap'
import type { MatchReview } from './useMatchReview'

interface ResultsScreenProps {
  readonly match: MatchState
  readonly difficulty: Difficulty
  /** The date key when this was a daily deal, and its saved result. */
  readonly daily: string | null
  readonly dailyResult?: DailyResult
  readonly unlocks: readonly AchievementStatus[]
  readonly review: MatchReview
  readonly labels: CardLabelStyle
  readonly loading: boolean
  readonly failed: boolean
  readonly onPlay: (deal: Deal) => void
  readonly onHome: () => void
}

const points = (value: number) => `${value} ${value === 1 ? 'point' : 'points'}`

/** After a match against a rival: the score, what to do next, and the match looked back on. */
export function ResultsScreen({ match, difficulty, daily, dailyResult, unlocks, review, labels, loading, failed, onPlay, onHome }: ResultsScreenProps) {
  const rival = personaFor(difficulty)
  const won = match.winner === 'human'
  const draw = match.winner === 'draw'
  const rules = rulesOf(match)
  const named = namedRules(rules)
  const lost = discardedPoints(match.history)
  const lead = points(Math.abs(match.humanScore - match.botScore))
  const next = won ? nextTier(difficulty) : null
  // Echo plays full standard games only, so the ladder of any other game ends at the Expert.
  const upNext = next === 'adaptive' && Object.keys(named).length > 0 ? null : next
  const deck = deckOf(match)
  return (
    <main className="results-page">
      <div className="results-card">
        <p className="eyebrow">{daily ? `Daily Deal · ${dailyLabel(daily)}` : 'Match complete'} · {rival.tier}{variantNote(rules)}</p>
        <h1>{draw ? 'An even table.' : won ? `You beat ${rival.name}.` : `${rival.name} takes it.`}</h1>
        <div className="final-score">
          <div><span>You</span><strong>{match.humanScore}</strong></div>
          <span aria-hidden="true">–</span>
          <div><span>{rival.name}</span><strong>{match.botScore}</strong></div>
        </div>
        <p className="results-copy">
          {draw ? `Level after ${deck} rounds.` : won ? `You finished ${lead} ahead.` : `${rival.name} finished ${lead} ahead.`}
          {match.carriedPot > 0 && ` The last round was tied, so nobody won its ${points(match.carriedPot)}.`}
          {lost > 0 && ` ${points(lost)} ${lost === 1 ? 'was' : 'were'} lost to ties.`}
        </p>
        <div className="results-actions">
          {upNext && (
            <button className="primary-button" type="button" onClick={() => onPlay({ tier: upNext, ...rules })} disabled={loading}>
              {loading ? 'Loading…' : `Take on ${personaFor(upNext).name}`} <span aria-hidden="true">→</span>
            </button>
          )}
          <button className={upNext ? 'secondary-button' : 'primary-button'} type="button" onClick={() => onPlay({ ...rules })} disabled={loading}>{loading && !upNext ? 'Loading…' : 'Play again'}</button>
          <button className="secondary-button" type="button" onClick={() => onPlay({ seed: match.seed, ...rules })} disabled={loading}>Replay this deal</button>
          <button className="secondary-button" type="button" onClick={onHome}>Change rival</button>
        </div>
        {failed && <LoadError name="Your next match" />}
        {unlocks.length > 0 && <MatchUnlocks unlocks={unlocks} />}
        {dailyResult && <DailyShare result={dailyResult} rivalName={rival.name} link={siteLink(window.location.href)} />}
        <CoachReview review={review} rivalName={rival.name} adapts={difficulty === 'expert' || difficulty === 'adaptive'} />
        <KeyMoments match={match} labels={labels} rival={rival.name} />
        <ScoreChart match={match} rival={rival.name} />
        <RoundRecap match={match} labels={labels} rival={rival.name} reviews={review.state.status === 'done' ? review.state.reviews : undefined} />
        <ChallengeShare url={challengeUrl(window.location.href, { seed: match.seed, tier: difficulty, ...named })} rivalName={rival.name} />
      </div>
    </main>
  )
}
