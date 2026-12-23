import { useMemo, type ReactNode } from 'react'
import { DAILY_TIER, dailyStats, dailySeed, siteLink } from '../game/daily'
import type { Challenge } from '../game/challenge'
import type { Difficulty } from '../game/engine'
import { playerBids, studiedMatches, tendencies } from '../game/habits'
import { LADDER_PERSONAS, personaFor } from '../game/personas'
import { isStandard, type Deal } from '../game/deal'
import { variantNote } from '../game/ruleChoices'
import { fullGames, type PlayerData, type SavedFriendMatch, type SavedMatch } from '../game/storage'
import type { MatchRules } from '../net/protocol'
import type { Open } from '../net/relayTransport'
import { AppMark } from './AppMark'
import { Crest } from './Crest'
import { DailyCard } from './DailyDeal'
import { FriendSection } from './FriendSection'
import { LoadError } from './LoadError'
import { RecordSection } from './RecordSection'
import { RulePickers } from './RulePickers'
import { WatchPicker } from './WatchPicker'

/** Which button a load belongs to: a new match's, or the one that resumes a saved match. */
export type LoadTarget = 'new' | 'resume'

interface HomeScreenProps {
  readonly data: PlayerData
  /** Today's date key, for the daily deal. */
  readonly today: string
  readonly difficulty: Difficulty
  readonly rules: MatchRules
  readonly onDifficulty: (difficulty: Difficulty) => void
  readonly onRules: (picked: Partial<MatchRules>) => void
  /** What is loading, and what failed to load. */
  readonly loading: LoadTarget | null
  readonly failed: LoadTarget | null
  readonly resumable: SavedMatch | null
  readonly challenge: Challenge | null
  readonly friendSaved: SavedFriendMatch | null
  /** Whether there is a relay to play a friend over. Without one, nothing about friends is offered. */
  readonly online: boolean
  readonly watchSeats: { readonly left: Difficulty; readonly right: Difficulty }
  readonly onWatchSeats: (left: Difficulty, right: Difficulty) => void
  readonly onWatch: () => void
  readonly onPlay: (deal?: Deal) => void
  readonly onGuided: () => void
  readonly onResume: () => void
  readonly onResign: () => void
  readonly onDismissChallenge: () => void
  readonly onRejoin: (saved: SavedFriendMatch) => void
  readonly onOpenRoom: (room: string, open: Open, name: string) => void
  readonly onTutorial: () => void
  readonly onSettings: () => void
  readonly onAbout: () => void
  readonly onReset: () => void
  /** The dialogs open over the page. */
  readonly children?: ReactNode
}

export function HomeScreen({
  data, today, difficulty, rules, onDifficulty, onRules, loading, failed, resumable, challenge, friendSaved, online, watchSeats, onWatchSeats, onWatch,
  onPlay, onGuided, onResume, onResign, onDismissChallenge, onRejoin, onOpenRoom, onTutorial, onSettings, onAbout, onReset, children,
}: HomeScreenProps) {
  const busy = loading !== null
  const rival = personaFor(difficulty)
  const echo = personaFor('adaptive')
  const firstRun = !data.coachSeen && data.matches.length === 0 && !resumable
  const standard = isStandard(rules)
  /** The matches Echo learns from, and what they say. */
  const habits = useMemo(() => {
    const full = fullGames(data.matches)
    const bids = playerBids(full)
    return { bids: bids.length, matches: studiedMatches(full), summary: tendencies(bids) }
  }, [data])
  const daily = data.daily.find((item) => item.date === today)
  const dailyWaiting = resumable?.daily === today
  const inFriendMatch = friendSaved?.status === 'playing'
  const rejoinable = online && friendSaved && (inFriendMatch || (friendSaved.status === 'lobby' && !friendSaved.left)) ? friendSaved : null
  const friendName = friendSaved?.friend || 'Your friend'

  return (
    <main className="home-page">
      <nav className="home-nav" aria-label="Main">
        <a className="brand" href="#top" aria-label="GOPS home"><AppMark /><span>GOPS</span></a>
        <div className="home-links">
          <a href="#rival">Rivals</a>
          {online && <a href="#friend">Friends</a>}
          <a href="#daily">Daily</a>
          <a href="#watch">Watch</a>
          <a href="#statistics">Record</a>
        </div>
        <div className="home-tools">
          <button type="button" onClick={onTutorial}>How to play</button>
          <button type="button" onClick={onSettings}>Settings</button>
        </div>
      </nav>

      {challenge && (
        <section className="resume-banner challenge-banner" aria-labelledby="challenge-banner-title">
          <div className="resume-copy">
            <p className="eyebrow">Challenge · {personaFor(challenge.tier).tier}{variantNote(challenge)}</p>
            <h2 id="challenge-banner-title">A friend dares you to beat {personaFor(challenge.tier).name}</h2>
            <span>You get the same prizes, in the same order, as they did.</span>
          </div>
          <div className="resume-actions">
            <button className="secondary-button" type="button" onClick={onDismissChallenge}>Not now</button>
            <button className="primary-button" type="button" onClick={() => onPlay({ ...challenge })} disabled={busy}>
              {loading === 'new' ? 'Loading…' : 'Play this deal'} <span aria-hidden="true">→</span>
            </button>
          </div>
        </section>
      )}

      {resumable && (
        <section className="resume-banner" aria-labelledby="resume-title">
          <div className="resume-copy">
            <p className="eyebrow">{resumable.daily ? 'Daily deal' : 'Match'} in progress · {personaFor(resumable.difficulty).tier}{variantNote(resumable.state)}</p>
            <h2 id="resume-title">Round {resumable.state.round} of {resumable.state.deckSize}: you {resumable.state.humanScore}, {personaFor(resumable.difficulty).name} {resumable.state.botScore}</h2>
            <span>Saved on this device.</span>
          </div>
          <div className="resume-actions">
            <button className="secondary-button" type="button" onClick={onResign} disabled={busy}>Resign</button>
            <button className="primary-button" type="button" onClick={onResume} disabled={busy}>
              {loading === 'resume' ? 'Loading…' : 'Resume match'} <span aria-hidden="true">→</span>
            </button>
          </div>
          {failed === 'resume' && <LoadError name={personaFor(resumable.difficulty).name} />}
        </section>
      )}

      {rejoinable && (
        <section className="resume-banner" aria-labelledby="rejoin-title">
          <div className="resume-copy">
            <p className="eyebrow">{inFriendMatch ? 'Friend match in progress' : 'Your room is open'} · Room {rejoinable.room}</p>
            <h2 id="rejoin-title">
              {inFriendMatch && rejoinable.table
                ? `Round ${rejoinable.table.round} of ${rejoinable.table.deckSize}: you ${rejoinable.table.mine}, ${friendName} ${rejoinable.table.theirs}`
                : rejoinable.friend ? `${rejoinable.friend} is in your room` : 'Waiting for your friend'}
            </h2>
            <span>Your seat is saved on this device.</span>
          </div>
          <div className="resume-actions">
            <button className="primary-button" type="button" onClick={() => onRejoin(rejoinable)}>{inFriendMatch ? 'Rejoin match' : 'Back to the room'} <span aria-hidden="true">→</span></button>
          </div>
        </section>
      )}

      <section className="hero" id="top">
        <div className="hero-copy">
          <p className="eyebrow"><span /> Game of Pure Strategy</p>
          <h1>Thirteen cards.<br /><em>Nothing</em> left to chance.</h1>
          <p className="hero-lede">You and your rival hold the same cards and bid them, in secret, for the same prizes. The better reader wins.</p>
          <div className="hero-actions">
            {firstRun ? (
              <button className="primary-button" type="button" onClick={onGuided} disabled={busy}>
                {loading === 'new' ? 'Loading…' : 'Play a guided first match'} <span aria-hidden="true">→</span>
              </button>
            ) : (
              <a className="primary-button" href="#rival">Choose your rival <span aria-hidden="true">↓</span></a>
            )}
            {online && <a className="secondary-button" href="#friend">Play a friend</a>}
            {firstRun && !online && <a className="secondary-button" href="#rival">Choose your rival</a>}
          </div>
        </div>
        <div className="hero-table" aria-hidden="true">
          <div className="orbit orbit-one" />
          <div className="orbit orbit-two" />
          <div className="hero-card hero-card-left"><span>A</span><b>♠</b></div>
          <div className="hero-card hero-card-main"><span>9</span><b>♦</b><small>PRIZE</small></div>
          <div className="hero-card hero-card-right"><span>K</span><b>♠</b></div>
        </div>
      </section>

      <DailyCard
        date={today}
        rivalName={personaFor(DAILY_TIER).name}
        played={daily ?? null}
        inProgress={dailyWaiting}
        stats={dailyStats(data.daily, today)}
        loading={busy}
        onPlay={() => (dailyWaiting ? onResume() : onPlay({ seed: dailySeed(today), tier: DAILY_TIER, daily: today }))}
        link={siteLink(window.location.href)}
      />

      <section className="difficulty-section" id="rival" aria-labelledby="difficulty-title">
        <div className="section-heading">
          <div><p className="eyebrow">Choose your rival</p><h2 id="difficulty-title">Who’s across the table?</h2></div>
          <p>Each rival beats the one before it. Most of them taught themselves the game.</p>
        </div>
        <div className="difficulty-grid">
          {LADDER_PERSONAS.map((item) => (
            <button
              className={`difficulty-card ${difficulty === item.id ? 'selected' : ''}`}
              type="button"
              key={item.id}
              onClick={() => onDifficulty(item.id)}
              aria-pressed={difficulty === item.id}
            >
              <span className="rival-mark"><Crest difficulty={item.id} size={44} /></span>
              <span className="rival-title"><strong>{item.name}</strong> <span className={`rival-level ${item.id}`}><span className="signal-bars" aria-hidden="true"><i /><i /><i /><i /></span>{item.tier}</span></span>
              <span className="difficulty-detail">{item.detail}</span>
              <span className="selection-check" aria-hidden="true">✓</span>
            </button>
          ))}
          <button
            className={`difficulty-card adaptive-card ${difficulty === echo.id ? 'selected' : ''}`}
            type="button"
            onClick={() => onDifficulty(echo.id)}
            aria-pressed={difficulty === echo.id}
            disabled={!standard}
          >
            <span className="rival-mark"><Crest difficulty={echo.id} size={44} /></span>
            <span className="rival-title"><strong>{echo.name}</strong> <span className="rival-level">{echo.tier}</span></span>
            <span className="difficulty-detail">{echo.detail}</span>
            <span className="adaptive-status">
              {!standard ? 'Plays the full game with the standard rules only.' : habits.bids === 0 ? 'Hasn’t seen you play yet.' : `Has studied ${habits.bids} of your bids from ${habits.matches} ${habits.matches === 1 ? 'match' : 'matches'}.`}
            </span>
            <span className="selection-check" aria-hidden="true">✓</span>
          </button>
        </div>
        <div className="rule-row"><RulePickers rules={rules} onChange={onRules} /></div>
        <div className="start-row">
          <p>Runs in your browser. Nothing you play leaves this device.</p>
          <button className="start-button" type="button" onClick={() => onPlay()} disabled={busy}>
            <span>{loading === 'new' ? `Loading ${rival.name}…` : `Play ${rival.name}${variantNote(rules)}`}</span><b aria-hidden="true">{loading === 'new' ? '···' : '→'}</b>
          </button>
        </div>
        {failed === 'new' && <LoadError name={rival.name} onRetry={() => onPlay()} />}
      </section>

      {online && <FriendSection playerName={data.settings.playerName ?? ''} onOpen={onOpenRoom} />}

      <WatchPicker left={watchSeats.left} right={watchSeats.right} onChange={onWatchSeats} onWatch={onWatch} />

      <RecordSection data={data} today={today} habits={habits} onReset={data.matches.length + data.friendMatches.length + data.daily.length > 0 || resumable ? onReset : undefined} busy={busy} />

      <footer>
        <span>GOPS, the Game of Pure Strategy</span>
        <span className="footer-about">Version {__APP_VERSION__} <button type="button" onClick={onAbout}>About and privacy</button></span>
      </footer>
      {children}
    </main>
  )
}
