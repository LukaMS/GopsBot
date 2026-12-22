import { useId, type ReactNode } from 'react'
import { totalPoints } from '../game/engine'
import { GAME_LENGTHS, ORDER_CHOICES, TIE_CHOICES } from '../game/ruleChoices'
import type { MatchRules } from '../net/protocol'

function Picker({ title, className = '', children }: { readonly title: string; readonly className?: string; readonly children: ReactNode }) {
  const id = useId()
  return (
    <div className={`length-picker ${className}`.trim()} role="group" aria-labelledby={id}>
      <span id={id} className="length-title">{title}</span>
      <div className="length-options">{children}</div>
    </div>
  )
}

function Option({ selected, onSelect, children }: { readonly selected: boolean; readonly onSelect: () => void; readonly children: ReactNode }) {
  return <button className={`length-option ${selected ? 'selected' : ''}`} type="button" aria-pressed={selected} onClick={onSelect}>{children}</button>
}

/** The three rule pickers: length, ties and prize order. `onChange` gets only what was picked. */
export function RulePickers({ rules, onChange }: { readonly rules: MatchRules; readonly onChange: (picked: Partial<MatchRules>) => void }) {
  return (
    <>
      <Picker title="Game length">
        {GAME_LENGTHS.map(({ deckSize, name }) => (
          <Option key={deckSize} selected={rules.deckSize === deckSize} onSelect={() => onChange({ deckSize })}>
            <strong>{name}</strong> <span>{deckSize} cards<span className="length-points"> · {totalPoints(deckSize)} points</span></span>
          </Option>
        ))}
      </Picker>
      <Picker title="Ties" className="tie-picker">
        {TIE_CHOICES.map(({ tieRule, name, detail }) => (
          <Option key={tieRule} selected={rules.tieRule === tieRule} onSelect={() => onChange({ tieRule })}><strong>{name}</strong> <span>{detail}</span></Option>
        ))}
      </Picker>
      <Picker title="Prizes" className="tie-picker">
        {ORDER_CHOICES.map(({ prizeOrder, name, detail }) => (
          <Option key={prizeOrder} selected={rules.prizeOrder === prizeOrder} onSelect={() => onChange({ prizeOrder })}><strong>{name}</strong> <span>{detail}</span></Option>
        ))}
      </Picker>
    </>
  )
}

/** The same rules for a guest, who watches the host pick them. */
export function RuleSummary({ rules }: { readonly rules: MatchRules }) {
  const length = GAME_LENGTHS.find(({ deckSize }) => deckSize === rules.deckSize)
  const ties = TIE_CHOICES.find(({ tieRule }) => tieRule === rules.tieRule)
  const order = ORDER_CHOICES.find(({ prizeOrder }) => prizeOrder === rules.prizeOrder)
  return (
    <dl className="rule-summary" aria-live="polite">
      <div><dt>Game length</dt><dd><strong>{length?.name}</strong> <span>{rules.deckSize} cards · {totalPoints(rules.deckSize)} points</span></dd></div>
      <div><dt>Ties</dt><dd><strong>{ties?.name}</strong> <span>{ties?.detail}</span></dd></div>
      <div><dt>Prizes</dt><dd><strong>{order?.name}</strong> <span>{order?.detail}</span></dd></div>
    </dl>
  )
}
