import { rankLabel, type CardLabelStyle, type MatchState, type Rank } from '../game/engine'
import { keyMoments, roundOutcome, scoreSeries } from '../game/recap'
import type { RoundReview } from '../game/review'
import { GradeCell } from './CoachReview'

const WIDTH = 300
const HEIGHT = 120
const PAD = 6

/** Cumulative score of both sides over the match's rounds. You are a solid line, the bot a dashed one. */
export function ScoreChart({ match, names = { left: 'You', right: 'Bot' } }: { readonly match: MatchState; readonly names?: { readonly left: string; readonly right: string } }) {
  const { human, bot } = scoreSeries(match.history)
  const top = Math.max(1, ...human, ...bot)
  const x = (index: number) => PAD + (index / (human.length - 1)) * (WIDTH - PAD * 2)
  const y = (value: number) => HEIGHT - PAD - (value / top) * (HEIGHT - PAD * 2)
  const path = (series: readonly number[]) => series.map((value, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(1)} ${y(value).toFixed(1)}`).join(' ')
  const label = `Score after each round. ${names.left} finished on ${match.humanScore}, ${names.right} on ${match.botScore}.`
  return (
    <figure className="score-chart">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={label} preserveAspectRatio="none">
        {[0.25, 0.5, 0.75].map((share) => <line key={share} className="chart-grid" x1={PAD} x2={WIDTH - PAD} y1={y(top * share)} y2={y(top * share)} />)}
        <path className="chart-line bot" d={path(bot)} />
        <path className="chart-line human" d={path(human)} />
      </svg>
      <figcaption>
        <span className="chart-key human"><i aria-hidden="true" />{names.left} {match.humanScore}</span>
        <span className="chart-key bot"><i aria-hidden="true" />{names.right} {match.botScore}</span>
        <span className="chart-axis">Round 1 → {match.deckSize} · up to {top} points</span>
      </figcaption>
    </figure>
  )
}

/** The moments worth remembering: the biggest pot, the longest carry, and a card spent too freely. */
export function KeyMoments({ match, labels }: { readonly match: MatchState; readonly labels: CardLabelStyle }) {
  const moments = keyMoments(match.history)
  const name = (rank: Rank) => rankLabel(rank, labels)
  const items: { title: string; text: string }[] = []
  if (moments.biggestPot) {
    const round = moments.biggestPot
    items.push({
      title: 'Biggest pot',
      text: `${round.winner === 'human' ? 'You took' : 'The bot took'} ${round.awarded} points in round ${round.round}, ${round.winner === 'human' ? `${name(round.humanBid)} over ${name(round.botBid)}` : `${name(round.botBid)} over your ${name(round.humanBid)}`}.`,
    })
  }
  if (moments.longestCarry) {
    const run = moments.longestCarry
    const length = run.to - run.from + 1
    const range = length === 1 ? `Round ${run.from} tied` : `Rounds ${run.from}–${run.to} all tied`
    items.push({ title: 'Longest carry', text: `${range}, and the pot grew to ${run.pot}${run.takenBy ? `. ${run.takenBy === 'human' ? 'You' : 'The bot'} won it.` : ', which nobody won.'}` })
  }
  if (moments.mostWasteful) {
    const round = moments.mostWasteful
    items.push({ title: 'Most generous bid', text: `In round ${round.round} you spent ${name(round.humanBid)} to beat a ${name(round.botBid)} for ${round.awarded} points. A smaller card would have won it too.` })
  }
  if (items.length === 0) return null
  return (
    <section className="key-moments" aria-labelledby="moments-title">
      <h2 id="moments-title">Key moments</h2>
      <ul>
        {items.map((item) => <li key={item.title}><strong>{item.title}</strong><span>{item.text}</span></li>)}
      </ul>
    </section>
  )
}

/** Every round on one line: the prize, both bids, and who got the pot, plus the coach's grade once the review has run. */
export function RoundRecap({ match, labels, reviews }: { readonly match: MatchState; readonly labels: CardLabelStyle; readonly reviews?: readonly RoundReview[] }) {
  return (
    <details className="round-recap">
      <summary>Round by round</summary>
      <table>
        <caption className="sr-only">Every round of the match</caption>
        <thead><tr><th scope="col">Rd</th><th scope="col">Prize</th><th scope="col">You</th><th scope="col">Bot</th><th scope="col">Result</th>{reviews && <th scope="col">Coach</th>}</tr></thead>
        <tbody>
          {match.history.map((round) => (
            <tr key={round.round} className={round.winner}>
              <th scope="row">{round.round}</th>
              <td>{rankLabel(round.prize, labels)}{round.potValue > round.prize ? ` +${round.potValue - round.prize}` : ''}</td>
              <td className={round.winner === 'human' ? 'took' : undefined}>{rankLabel(round.humanBid, labels)}</td>
              <td className={round.winner === 'bot' ? 'took' : undefined}>{rankLabel(round.botBid, labels)}</td>
              <td className="outcome">{roundOutcome(round)}</td>
              {reviews && <GradeCell review={reviews.find((review) => review.round === round.round)} />}
            </tr>
          ))}
        </tbody>
      </table>
      {reviews && <p className="round-recap-note">“9 of 11 cards fine” means nine of the eleven cards in your hand were as good as the best one (within 0.5% of win chance). A round is flat when at least two thirds were.</p>}
    </details>
  )
}
