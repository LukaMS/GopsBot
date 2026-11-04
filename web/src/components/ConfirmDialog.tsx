import { useId, useRef, type ReactNode } from 'react'
import { useDialog } from './useDialog'

interface ConfirmDialogProps {
  readonly title: string
  readonly children: ReactNode
  readonly confirmLabel: string
  readonly onConfirm: () => void
  readonly onCancel: () => void
  readonly cancelLabel?: string
  /** An optional third choice shown between cancel and confirm, e.g. "Resume instead". */
  readonly secondary?: { readonly label: string; readonly onClick: () => void }
  readonly tone?: 'danger' | 'default'
}

export function ConfirmDialog({ title, children, confirmLabel, onConfirm, onCancel, cancelLabel = 'Cancel', secondary, tone = 'default' }: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLElement | null>(null)
  const cancelRef = useRef<HTMLButtonElement | null>(null)
  const titleId = useId()
  const bodyId = useId()
  // Start on the safe choice so a stray Enter never confirms something destructive.
  useDialog(dialogRef, onCancel, cancelRef)
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onCancel()}>
      <section ref={dialogRef} className={`confirm-modal ${tone}`} role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId}>
        <h2 id={titleId}>{title}</h2>
        <div id={bodyId} className="confirm-body">{children}</div>
        <div className="confirm-actions">
          <button ref={cancelRef} className="secondary-button" type="button" onClick={onCancel}>{cancelLabel}</button>
          {secondary && <button className="secondary-button" type="button" onClick={secondary.onClick}>{secondary.label}</button>}
          <button className="primary-button" type="button" onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </section>
    </div>
  )
}
