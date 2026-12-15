import { useRef, useState } from 'react'

/** The results page's challenge link: a read-only field with a copy button. */
export function ChallengeShare({ url, rivalName }: { readonly url: string; readonly rivalName: string }) {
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

  return (
    <section className="challenge-share" aria-labelledby="challenge-title">
      <div>
        <p className="eyebrow" id="challenge-title">Challenge a friend</p>
        <p>Anyone with this link plays the same deal against {rivalName}.</p>
      </div>
      <div className="challenge-field">
        <input ref={fieldRef} readOnly value={url} aria-label="Challenge link" onFocus={(event) => event.currentTarget.select()} />
        <button className="secondary-button" type="button" onClick={copy}>Copy link</button>
      </div>
      <p className="challenge-status" role="status">
        {status === 'copied' ? 'Link copied.' : status === 'select' ? 'Press Ctrl+C (⌘C on a Mac) to copy the selected link.' : ''}
      </p>
    </section>
  )
}
