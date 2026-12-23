import { useState } from 'react'
import type { BotClient } from '../bot/client'
import { coachModel } from '../bot/coachModel'
import { coachTip } from '../game/coach'
import { rulesOf } from '../game/deal'
import { rankLabel, type Difficulty, type MatchState, type Rank } from '../game/engine'
import { personaFor } from '../game/personas'
import { playerPosition, suggestedBids } from '../game/review'
import type { Settings } from '../game/storage'
import { Crest } from './Crest'
import { GameTable } from './GameTable'
import type { BotMatch } from './useBotMatch'

/** Tiers where the player may ask the coach for a hint during play (plan 6.1). */
const HINT_TIERS: ReadonlySet<Difficulty> = new Set(['beginner', 'casual'])

/** A hint for one round: loading, the suggested bids, or a failure. */
interface Hint {
  readonly round: number
  readonly status: 'loading' | 'ready' | 'error'
  readonly options: readonly { readonly rank: Rank; readonly share: number }[]
}

interface BotTableProps {
  readonly bot: BotClient
  readonly game: BotMatch
  readonly match: MatchState
  readonly difficulty: Difficulty
  readonly settings: Settings
  readonly onSettingsChange: (changes: Partial<Settings>) => void
  readonly onRulesClosed: () => void
  readonly onLeave: () => void
}

/** The table against a bot, with the hints and the guided match's tips. Give it a new `key` for every match. */
export function BotTable({ bot, game, match, difficulty, settings, onSettingsChange, onRulesClosed, onLeave }: BotTableProps) {
  const { thinking, reveal } = game
  const revealing = reveal !== null
  const rival = personaFor(difficulty)
  const label = (rank: Rank) => rankLabel(rank, settings.cardLabels)
  const [hint, setHint] = useState<Hint | null>(null)
  const [tips, setTips] = useState(game.guided)
  /** The last round whose tip was put away. */
  const [tipDismissed, setTipDismissed] = useState(0)

  async function requestHint() {
    if (match.phase !== 'awaiting_bid' || thinking || revealing) return
    const { round } = match
    const update = (changes: Partial<Hint>) => setHint((current) => (current?.round === round ? { ...current, ...changes } : current))
    setHint({ round, status: 'loading', options: [] })
    try {
      const model = await coachModel(rulesOf(match))
      update({ status: 'ready', options: suggestedBids(await bot.analyze(model.url, model.sha256, playerPosition(match), model.rules)) })
    } catch {
      update({ status: 'error' })
    }
  }

  const canHint = HINT_TIERS.has(difficulty) && match.phase === 'awaiting_bid'
  const shownHint = canHint && !revealing && hint?.round === match.round ? hint : null
  const hinted = new Set(shownHint?.status === 'ready' ? shownHint.options.map((option) => option.rank) : [])
  const tip = tips && !thinking && !revealing && match.currentPrize !== null && match.round <= 3 && tipDismissed < match.round ? coachTip(match.round, label(match.currentPrize), rival.name) : null

  return (
    <GameTable
      match={match}
      rival={{ name: rival.name, tag: rival.tier, crest: (size, className) => <Crest difficulty={difficulty} size={size} className={className} /> }}
      reveal={reveal}
      onSkipReveal={game.skipReveal}
      busy={thinking}
      status={thinking ? <span className="thinking"><i /><i /><i /> {rival.name} is thinking</span> : undefined}
      onBid={(rank) => void game.playBid(rank)}
      onFinish={() => void game.finishNow()}
      onLeave={onLeave}
      settings={settings}
      onSettingsChange={onSettingsChange}
      onRulesClosed={onRulesClosed}
      error={game.error}
      engineReadout={game.readout}
      hinted={hinted}
      handAction={canHint && !shownHint && (
        <button className="hint-button" type="button" disabled={thinking || revealing} onClick={() => void requestHint()}>Hint</button>
      )}
      notes={(
        <>
          {tip && (
            <aside className="coach" aria-label="Coach tip">
              <p><strong>{tip.title}</strong> {tip.body}</p>
              <div><button type="button" onClick={() => setTipDismissed(match.round)}>Got it</button><button type="button" onClick={() => setTips(false)}>Hide tips</button></div>
            </aside>
          )}
          {shownHint && (
            <aside className="coach coach-hint" aria-label="Coach hint">
              <p role="status">
                {shownHint.status === 'loading' && 'Looking at the table…'}
                {shownHint.status === 'error' && 'No hint this time. Try again next round.'}
                {shownHint.status === 'ready' && (
                  <>
                    <strong>{shownHint.options.length === 1 ? 'Best bid:' : 'Best mix:'}</strong>{' '}
                    {shownHint.options.length === 1
                      ? `${label(shownHint.options[0].rank)}.`
                      : `${shownHint.options.map((option) => `${label(option.rank)} (${Math.round(option.share * 100)}%)`).join(', ')}. Mixing keeps you hard to read.`}
                  </>
                )}
              </p>
              <div><button type="button" onClick={() => setHint(null)} aria-label="Hide hint">Hide</button></div>
            </aside>
          )}
        </>
      )}
    />
  )
}
