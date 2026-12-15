import { useRef, useState } from 'react'
import { dailyGrid, dailyGridDescription, dailyLabel, dailyShareText, type DailyResult, type DailyStats } from '../game/daily'

function verdict(result: DailyResult): string {
  if (result.forfeit) return 'left unfinished'
  return result.result === 'human' ? 'won' : result.result === 'draw' ? 'drew' : 'lost'
}

/** The emoji grid for a finished daily deal, the text that gets shared, and a button to copy it. */
export function DailyShare({ result, rivalName, link }: { readonly result: DailyResult; readonly rivalName: string; readonly link: string }) {
  const [status, setStatus] = useState<'copied' | 'select' | null>(null)
  const fieldRef = useRef<HTMLTextAreaElement | null>(null)
  const text = dailyShareText(result, rivalName, link)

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
    clipboard.writeText(text).then(
      () => setStatus('copied'),
      () => selectField(),
    )
  }

  return (
    <div className="daily-share">
      <p className="daily-grid" role="img" aria-label={`Rounds: ${dailyGridDescription(result)}`}>{dailyGrid(result)}</p>
      <textarea ref={fieldRef} readOnly rows={4} value={text} aria-label="Result to share" onFocus={(event) => event.currentTarget.select()} />
      <div className="daily-share-actions">
        <button className="secondary-button" type="button" onClick={copy}>Copy result</button>
        <span className="challenge-status" role="status">
          {status === 'copied' ? 'Result copied.' : status === 'select' ? 'Press Ctrl+C (⌘C on a Mac) to copy the selected text.' : ''}
        </span>
      </div>
    </div>
  )
}

interface DailyCardProps {
  readonly date: string
  readonly rivalName: string
  /** Today's finished result, if there is one. */
  readonly played: DailyResult | null
  /** A saved daily match is waiting, which Resume continues. */
  readonly inProgress: boolean
  readonly stats: DailyStats
  readonly loading: boolean
  readonly onPlay: () => void
  readonly link: string
}

/** The home screen's Daily Deal: the same deal for everyone today, one attempt, against the Expert. */
export function DailyCard({ date, rivalName, played, inProgress, stats, loading, onPlay, link }: DailyCardProps) {
  const streak = `${stats.streak} ${stats.streak === 1 ? 'day' : 'days'} in a row`
  return (
    <section className="daily-section" id="daily" aria-labelledby="daily-title">
      <div className="daily-copy">
        <p className="eyebrow">Daily Deal · {dailyLabel(date)}</p>
        <h2 id="daily-title">
          {!played ? 'Today’s deal is the same for everyone.' : played.forfeit ? `You left today’s deal unfinished, ${played.humanScore}–${played.botScore}.` : `You ${verdict(played)} today’s deal, ${played.humanScore}–${played.botScore}.`}
        </h2>
        <p>
          {played
            ? `A new deal arrives at midnight. Streak: ${streak} (best ${stats.bestStreak}). Won ${stats.wins} of ${stats.played}.`
            : `One match against ${rivalName}, with the same prize order as every other player today. You get one try.${stats.played > 0 ? ` Streak: ${streak}.` : ''}`}
        </p>
        {!played && (
          <button className="primary-button" type="button" onClick={onPlay} disabled={loading}>
            {loading ? 'Loading rival…' : inProgress ? 'Resume today’s deal' : 'Play today’s deal'} <span>→</span>
          </button>
        )}
      </div>
      {played && <DailyShare result={played} rivalName={rivalName} link={link} />}
    </section>
  )
}
