import { CopyLink } from './CopyLink'

/** The results page's challenge link: a read-only field with a copy button. */
export function ChallengeShare({ url, rivalName }: { readonly url: string; readonly rivalName: string }) {
  return (
    <section className="challenge-share" aria-labelledby="challenge-title">
      <div>
        <p className="eyebrow" id="challenge-title">Challenge a friend</p>
        <p>Whoever opens this link plays the same deal against {rivalName}.</p>
      </div>
      <CopyLink url={url} label="Challenge link" shareText={`Can you beat ${rivalName} on this deal?`} />
    </section>
  )
}
