import { useRef, useState } from 'react'
import { PlayingCard } from './PlayingCard'
import { useDialog } from './useDialog'

interface TutorialProps {
  readonly onClose: () => void
}

const steps = [
  {
    title: 'A prize turns up',
    body: 'Each round turns up one diamond. It’s worth its rank: 1 point for an Ace, 11 for a Jack, 13 for a King.',
  },
  {
    title: 'You both bid',
    body: 'You and your rival hold the same cards, Ace to King. Pick one in secret. Both bids turn over together, and a card you’ve bid is gone for good.',
  },
  {
    title: 'The higher bid wins',
    body: 'The higher card takes the prize. After a tie, the prize stays and joins the next one. When the cards run out, whoever has more points wins.',
  },
]

/** The rules in three steps. */
export function Tutorial({ onClose }: TutorialProps) {
  const [step, setStep] = useState(0)
  const dialogRef = useRef<HTMLElement | null>(null)
  useDialog(dialogRef, onClose)
  const last = step === steps.length - 1
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section ref={dialogRef} className="tutorial-modal" role="dialog" aria-modal="true" aria-labelledby="tutorial-title">
        <button className="icon-button modal-close" type="button" onClick={onClose} aria-label="Close">×</button>
        <div className="tutorial-visual" aria-hidden="true">
          {step === 0 && <div className="tutorial-card"><PlayingCard rank={8} suit="diamond" /><span className="pot-chip">8 points</span></div>}
          {step === 1 && <><PlayingCard rank={9} suit="spade" /><div className="card-back"><span>G</span></div></>}
          {step === 2 && <><div className="tutorial-card"><PlayingCard rank={9} suit="spade" /><span className="pot-chip">+8 points</span></div><PlayingCard rank={6} suit="club" /></>}
        </div>
        <div className="tutorial-copy" aria-live="polite">
          <p className="eyebrow">How to play · {step + 1} of {steps.length}</p>
          <h2 id="tutorial-title">{steps[step].title}</h2>
          <p>{steps[step].body}</p>
          {last && <p className="tutorial-more">You can also play with 9 or 7 cards, lose tied prizes, or see every prize from the start.</p>}
        </div>
        <div className="tutorial-footer">
          {step > 0 && <button className="secondary-button" type="button" onClick={() => setStep(step - 1)}>Back</button>}
          <button className="primary-button" type="button" onClick={() => (last ? onClose() : setStep(step + 1))}>{last ? 'Got it' : 'Next'}</button>
        </div>
      </section>
    </div>
  )
}
