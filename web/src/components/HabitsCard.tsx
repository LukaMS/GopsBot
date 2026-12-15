import { useContext } from 'react'
import { rankLabel, type Rank } from '../game/engine'
import { MIN_TENDENCY_BIDS, PROFILE_MATCHES, type Tendencies } from '../game/habits'
import { CardLabelContext } from './cardLabels'

const WIDTH = 320
const HEIGHT = 220
const LEFT = 30
const RIGHT = 10
const TOP = 10
const BOTTOM = 30

const x = (prize: number) => LEFT + ((prize - 1) / 12) * (WIDTH - LEFT - RIGHT)
const y = (card: number) => HEIGHT - BOTTOM - ((card - 1) / 12) * (HEIGHT - TOP - BOTTOM)
const percent = (share: number) => `${Math.round(share * 100)}%`

/** One sentence on how far above or below the prize the player bids. */
function offsetSentence(offset: number): string {
  if (Math.abs(offset) < 0.25) return 'On average your bids sit right on the prize.'
  const amount = Math.abs(offset).toFixed(1)
  return `On average you bid ${amount} ${amount === '1.0' ? 'card' : 'cards'} ${offset > 0 ? 'above' : 'below'} the prize.`
}

/**
 * Your bid-vs-prize habits from the saved matches (plan 6.5): for each prize, the average card you
 * bid and the range, against the line where the bid equals the prize. Echo learns from the same bids.
 */
export function HabitsCard({ tendencies, matches, rivalName }: { readonly tendencies: Tendencies; readonly matches: number; readonly rivalName: string }) {
  const labels = useContext(CardLabelContext)
  const name = (rank: number) => rankLabel(rank as Rank, labels)
  if (tendencies.bids < MIN_TENDENCY_BIDS) {
    return (
      <div className="habits-card" data-testid="habits">
        <p className="record-label">Your habits</p>
        <p className="record-value">Not enough bids yet</p>
        <p className="record-note">Finish a couple of matches and your bids against each prize appear here. Matches saved before this version didn’t keep their bids.</p>
      </div>
    )
  }
  const played = tendencies.byPrize.filter((item) => item.count > 0)
  const description = `Your average bid for each prize, from ${tendencies.bids} bids. `
    + played.map((item) => `Prize ${name(item.prize)}: ${item.mean!.toFixed(1)}`).join(', ') + '.'
  return (
    <div className="habits-card" data-testid="habits">
      <p className="record-label">Your habits</p>
      <p className="record-value">You bid within one card of the prize {percent(tendencies.nearPrize)} of the time</p>
      <figure className="habits-chart">
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={description}>
          {[1, 4, 7, 10, 13].map((card) => (
            <g key={card}>
              <line className="habits-grid" x1={LEFT} x2={WIDTH - RIGHT} y1={y(card)} y2={y(card)} />
              <text className="habits-tick" x={LEFT - 8} y={y(card) + 4} textAnchor="end">{name(card)}</text>
              <text className="habits-tick" x={x(card)} y={HEIGHT - BOTTOM + 16} textAnchor="middle">{name(card)}</text>
            </g>
          ))}
          <line className="habits-diagonal" x1={x(1)} y1={y(1)} x2={x(13)} y2={y(13)} />
          {played.map((item) => (
            <g key={item.prize} className="habits-mark">
              <title>{`Prize ${name(item.prize)}: ${item.count} ${item.count === 1 ? 'bid' : 'bids'}, average ${item.mean!.toFixed(1)}, from ${name(item.lowest!)} to ${name(item.highest!)}`}</title>
              <rect className="habits-hit" x={x(item.prize) - 11} y={TOP} width={22} height={HEIGHT - TOP - BOTTOM} />
              {item.lowest !== item.highest && <line className="habits-range" x1={x(item.prize)} x2={x(item.prize)} y1={y(item.lowest!)} y2={y(item.highest!)} />}
              <circle className="habits-dot" cx={x(item.prize)} cy={y(item.mean!)} r={4.5} />
            </g>
          ))}
          <text className="habits-axis" x={WIDTH - RIGHT} y={HEIGHT - 2} textAnchor="end">Prize →</text>
        </svg>
        <figcaption>
          Across: the prize. Up: the card you bid. Dots are your average bid, bars run from your lowest bid to your highest,
          and the <span className="habits-key" aria-hidden="true" /> dashed line is where the bid equals the prize.
        </figcaption>
      </figure>
      <ul className="habits-notes">
        <li>{offsetSentence(tendencies.meanOffset)}</li>
        {tendencies.lowOnSmall !== null && <li>On prizes of 4 or less, you play one of your three lowest cards {percent(tendencies.lowOnSmall)} of the time.</li>}
        <li>{rivalName} studies these bids: your last {matches} {matches === 1 ? 'match' : 'matches'} (at most {PROFILE_MATCHES}), recent ones counting more.</li>
      </ul>
      <details className="habits-table">
        <summary>Show as a table</summary>
        <table>
          <caption className="sr-only">Your bids for each prize</caption>
          <thead><tr><th scope="col">Prize</th><th scope="col">Bids</th><th scope="col">Average</th><th scope="col">Lowest</th><th scope="col">Highest</th></tr></thead>
          <tbody>
            {played.map((item) => (
              <tr key={item.prize}><th scope="row">{name(item.prize)}</th><td>{item.count}</td><td>{item.mean!.toFixed(1)}</td><td>{name(item.lowest!)}</td><td>{name(item.highest!)}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  )
}
