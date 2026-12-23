import { useId, useRef } from 'react'
import type { RevealSpeed, Settings } from '../game/storage'
import type { CardLabelStyle } from '../game/engine'
import { playSound } from './sound'
import { useDialog } from './useDialog'

interface SettingsDialogProps {
  /** Opened at a friend's table, where the helpers are off whatever the switch says. */
  readonly online?: boolean
  readonly settings: Settings
  readonly onChange: (changes: Partial<Settings>) => void
  readonly onClose: () => void
}

interface Choice<T extends string> {
  readonly value: T
  readonly label: string
}

const SPEEDS: ReadonlyArray<Choice<RevealSpeed>> = [
  { value: 'relaxed', label: 'Relaxed' },
  { value: 'normal', label: 'Normal' },
  { value: 'fast', label: 'Fast' },
]

const LABELS: ReadonlyArray<Choice<CardLabelStyle>> = [
  { value: 'faces', label: 'A · J · Q · K' },
  { value: 'numbers', label: '1 · 11 · 12 · 13' },
]

function Segmented<T extends string>({ legend, hint, name, choices, value, onSelect }: {
  legend: string
  hint: string
  name: string
  choices: ReadonlyArray<Choice<T>>
  value: T
  onSelect: (value: T) => void
}) {
  return (
    <fieldset className="setting">
      <legend>{legend}</legend>
      <p className="setting-hint">{hint}</p>
      <div className="segmented">
        {choices.map((choice) => (
          <label key={choice.value} className={choice.value === value ? 'checked' : ''}>
            <input type="radio" name={name} value={choice.value} checked={choice.value === value} onChange={() => onSelect(choice.value)} />
            <span>{choice.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function Toggle({ label, hint, checked, onToggle }: { label: string; hint: string; checked: boolean; onToggle: (checked: boolean) => void }) {
  const hintId = useId()
  return (
    <label className="setting toggle">
      <span className="toggle-copy">
        <strong>{label}</strong>
        <span id={hintId} className="setting-hint">{hint}</span>
      </span>
      <input type="checkbox" role="switch" checked={checked} aria-describedby={hintId} onChange={(event) => onToggle(event.target.checked)} />
      <span className="switch" aria-hidden="true" />
    </label>
  )
}

export function SettingsDialog({ online = false, settings, onChange, onClose }: SettingsDialogProps) {
  const dialogRef = useRef<HTMLElement | null>(null)
  const titleId = useId()
  const speedName = useId()
  const labelsName = useId()
  useDialog(dialogRef, onClose)
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section ref={dialogRef} className="settings-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header>
          <h2 id={titleId}>Settings</h2>
          <button className="icon-button modal-close" type="button" onClick={onClose} aria-label="Close settings">×</button>
        </header>
        <Segmented
          legend="Reveal speed"
          hint="How long the bids stay on the table. Tap the table to skip ahead."
          name={speedName}
          choices={SPEEDS}
          value={settings.revealSpeed}
          onSelect={(revealSpeed) => onChange({ revealSpeed })}
        />
        <Segmented
          legend="Card labels"
          hint="Numbers show what each card is worth."
          name={labelsName}
          choices={LABELS}
          value={settings.cardLabels}
          onSelect={(cardLabels) => onChange({ cardLabels })}
        />
        <Toggle
          label="Tap again to play"
          hint="Tap a selected card a second time to play it."
          checked={settings.tapToPlay}
          onToggle={(tapToPlay) => onChange({ tapToPlay })}
        />
        <Toggle
          label="Table helpers"
          hint={online
            ? 'Not available against a friend, so that you both play from memory. This switch is for matches against the bots.'
            : 'Show the cards your rival still holds and which prizes are gone. Bots only: a match against a friend never shows them.'}
          checked={settings.helpers}
          onToggle={(helpers) => onChange({ helpers })}
        />
        <Toggle
          label="Sound effects"
          hint="Quiet sounds for the deal, the bids and the pot."
          checked={settings.soundEffects}
          onToggle={(soundEffects) => {
            onChange({ soundEffects })
            if (soundEffects) playSound('win')
          }}
        />
        <p className="settings-note">Saved on this device.</p>
        <div className="settings-actions">
          <button className="primary-button" type="button" onClick={onClose}>Done</button>
        </div>
      </section>
    </div>
  )
}
