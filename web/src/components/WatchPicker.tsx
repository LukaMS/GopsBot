import type { Difficulty } from '../game/engine'
import { LADDER_PERSONAS } from '../game/personas'
import { Crest } from './Crest'

interface WatchPickerProps {
  readonly left: Difficulty
  readonly right: Difficulty
  readonly onChange: (left: Difficulty, right: Difficulty) => void
  readonly onWatch: () => void
}

function SeatChoice({ title, value, onPick }: { readonly title: string; readonly value: Difficulty; readonly onPick: (tier: Difficulty) => void }) {
  return (
    <div className="watch-seat" role="group" aria-label={title}>
      <span className="watch-seat-title">{title}</span>
      <div>
        {LADDER_PERSONAS.map((persona) => (
          <button key={persona.id} type="button" aria-pressed={value === persona.id} onClick={() => onPick(persona.id)}>
            <Crest difficulty={persona.id} size={24} />
            <span>{persona.name}</span>
            <small>{persona.tier}</small>
          </button>
        ))}
      </div>
    </div>
  )
}

/** Home-screen section for watch mode (plan 6.6): choose two players and sit back. */
export function WatchPicker({ left, right, onChange, onWatch }: WatchPickerProps) {
  return (
    <section className="watch-section" id="watch" aria-labelledby="watch-title">
      <div className="watch-section-copy">
        <p className="eyebrow">Watch mode</p>
        <h2 id="watch-title">Learn by watching the table play.</h2>
        <p>Two bots play a full match while a commentator explains each round: who won, what it cost, and what it means for the rounds ahead. Pause or step through at your own pace.</p>
      </div>
      <div className="watch-seats">
        <SeatChoice title="Left player" value={left} onPick={(tier) => onChange(tier, right)} />
        <SeatChoice title="Right player" value={right} onPick={(tier) => onChange(left, tier)} />
      </div>
      <button className="primary-button watch-start" type="button" onClick={onWatch}>Watch this match <span>→</span></button>
    </section>
  )
}
