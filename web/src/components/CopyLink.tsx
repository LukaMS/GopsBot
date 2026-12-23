import { useRef, useState } from 'react'

interface CopyLinkProps {
  readonly url: string
  /** The field's name for screen readers. */
  readonly label: string
  /** Offers the device's share sheet too, where it has one, with these words before the link. */
  readonly shareText?: string
}

/** A read-only link with a copy button. Without a clipboard it selects the link for the player to copy. */
export function CopyLink({ url, label, shareText }: CopyLinkProps) {
  const [status, setStatus] = useState<'copied' | 'select' | null>(null)
  const fieldRef = useRef<HTMLInputElement | null>(null)

  function selectField() {
    fieldRef.current?.focus()
    fieldRef.current?.select()
    setStatus('select')
  }

  function copy() {
    const clipboard = globalThis.navigator?.clipboard
    if (!clipboard) {
      selectField()
      return
    }
    clipboard.writeText(url).then(
      () => setStatus('copied'),
      () => selectField(),
    )
  }

  const canShare = shareText !== undefined && typeof globalThis.navigator?.share === 'function'

  return (
    <>
      <div className="challenge-field">
        <input ref={fieldRef} readOnly value={url} aria-label={label} onFocus={(event) => event.currentTarget.select()} />
        <button className="secondary-button" type="button" onClick={copy}>Copy link</button>
        {/* Closing the share sheet rejects too, and needs no message. */}
        {canShare && <button className="primary-button" type="button" onClick={() => void navigator.share({ text: shareText, url }).catch(() => undefined)}>Share link</button>}
      </div>
      <p className="challenge-status" role="status">
        {status === 'copied' ? 'Link copied.' : status === 'select' ? 'Press Ctrl+C (⌘C on a Mac) to copy the selected link.' : ''}
      </p>
    </>
  )
}
