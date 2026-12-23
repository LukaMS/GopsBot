import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { loadManifest, modelFor } from './bot/catalogue'
import { BotClient } from './bot/client'
import { coachModel, engineRules, modelsBase } from './bot/coachModel'
import { AboutDialog } from './components/AboutDialog'
import { BotTable } from './components/BotTable'
import { CardLabelContext } from './components/cardLabels'
import { FriendInvite } from './components/FriendInvite'
import { FriendMatch } from './components/FriendMatch'
import { EraseData, FriendStillWaiting, ReplaceMatch, ResignMatch } from './components/HomeDialogs'
import { HomeScreen } from './components/HomeScreen'
import { usePrefersReducedMotion } from './components/motion'
import { ResultsScreen } from './components/ResultsScreen'
import { SettingsDialog } from './components/SettingsDialog'
import { Tutorial } from './components/Tutorial'
import { UpdateNotice } from './components/UpdateNotice'
import { useBotMatch } from './components/useBotMatch'
import { useMatchReview, type Coach } from './components/useMatchReview'
import { WatchMode } from './components/WatchMode'
import { parseChallenge, type Challenge } from './game/challenge'
import { dailyKey } from './game/daily'
import { isStandard, rulesOf, type Deal } from './game/deal'
import type { Difficulty } from './game/engine'
import { friendSummary } from './game/friends'
import {
  clearPlayerData,
  leaveFriendRoom,
  loadFriendMatch,
  loadPlayerData,
  markTutorialSeen,
  recordFriendMatch,
  saveDeckPreference,
  savePreference,
  savePrizeOrderPreference,
  saveSettings,
  saveTieRulePreference,
  type PlayerData,
  type SavedFriendMatch,
  type Settings,
} from './game/storage'
import { parseFriendLink, takeLocalSeat, type FriendLink, type TakeSeat } from './net/localRoom'
import { parseRoomLink, relayUrl, roomUrl, takeOnlineSeat } from './net/onlineRoom'
import { cleanName, STANDARD_RULES, type MatchRules, type Seat } from './net/protocol'
import type { Open } from './net/relayTransport'
import type { GameResult } from './net/session'

type Screen = 'home' | 'game' | 'results' | 'watch' | 'invite' | 'friend'

/** Which dialog is open over the home page; `friend` also opens over an invitation. */
type Dialog = 'rules' | 'settings' | 'about' | 'resign' | 'replace' | 'erase' | 'friend' | null

const preferredRules = ({ preferredDeckSize, preferredTieRule, preferredPrizeOrder }: PlayerData): MatchRules => ({ deckSize: preferredDeckSize, tieRule: preferredTieRule, prizeOrder: preferredPrizeOrder })

function roomLink(room: string, name: string | undefined, rules: MatchRules): FriendLink {
  return { name: name || null, rules, room }
}

/** Takes a link's parameters out of the address bar, so that a reload doesn't follow it again. */
const clearAddress = () => window.history.replaceState(null, '', window.location.pathname)

export function App() {
  const initialData = useMemo(() => loadPlayerData(), [])
  const [playerData, setPlayerData] = useState<PlayerData>(initialData)
  const settings = playerData.settings
  const reducedMotion = usePrefersReducedMotion()

  /** The table shared with a friend: one opened from the home page or an invitation, or with a second tab (`?friend=local`, plan 7.2). */
  const [friendTable, setFriendTable] = useState<{ readonly link: FriendLink; readonly takeSeat: TakeSeat } | null>(() => {
    const link = parseFriendLink(window.location.search)
    if (link) return { link, takeSeat: takeLocalSeat }
    // A reload in a room goes straight back to the same seat (plan P7.5).
    const room = parseRoomLink(window.location.search)
    const saved = loadFriendMatch()
    if (!room || saved?.room !== room || saved.left || !relayUrl()) return null
    return { link: roomLink(room, initialData.settings.playerName, preferredRules(initialData)), takeSeat: takeOnlineSeat(room, 'join') }
  })
  /** The online room to go back to, while it lives (plan P7.5). */
  const [friendSaved, setFriendSaved] = useState<SavedFriendMatch | null>(() => loadFriendMatch())
  /** The code in a `?room=CODE` link (plan P7.4), which is an invitation until the player accepts it. */
  const [invitation] = useState(() => (friendTable ? null : parseRoomLink(window.location.search)))
  /** A challenge link (`?seed=…&tier=…`) is offered on the home page until it is played or dismissed. */
  const [challenge, setChallenge] = useState<Challenge | null>(() => parseChallenge(window.location.search))

  const [screen, setScreen] = useState<Screen>(friendTable ? 'friend' : invitation ? 'invite' : 'home')
  const [dialog, setDialog] = useState<Dialog>(null)
  /** The section the home page opens on: the picker after a match, or the friend section after a room. */
  const scrollTargetRef = useRef<'rival' | 'friend' | null>(null)

  const [difficulty, setDifficulty] = useState<Difficulty>(challenge?.tier ?? initialData.preferredDifficulty)
  /** The rules picked on the home page; a challenge or a rematch keeps its own. Echo plays the standard ones only. */
  const [rules, setRules] = useState<MatchRules>(initialData.preferredDifficulty === 'adaptive' ? STANDARD_RULES : preferredRules(initialData))
  /** The deal waiting for an answer about the match it would replace. */
  const [pendingDeal, setPendingDeal] = useState<Deal | undefined>(undefined)
  /** Watch mode (plan 6.6): who sits where. `run` changes for each new deal, which restarts the watched match. */
  const [watchSeats, setWatchSeats] = useState<{ left: Difficulty; right: Difficulty }>({ left: 'expert', right: 'skilled' })
  const [watchRun, setWatchRun] = useState(0)

  /** One client for the whole visit; it keeps its worker and loaded models between matches. */
  const [bot] = useState(() => new BotClient())
  const game = useBotMatch({
    bot,
    settings,
    difficulty,
    rules,
    onDifficulty: setDifficulty,
    onData: setPlayerData,
    onStart: (deal) => {
      setScreen('game')
      if (deal?.seed !== undefined && !deal.daily) dismissChallenge()
    },
    onFinish: () => setScreen('results'),
  })
  const { match, resumable } = game
  const review = useMatchReview(screen === 'results' ? match : null, {
    review: (...bid) => reviewBid(match ? rulesOf(match) : STANDARD_RULES, ...bid),
  })

  useEffect(() => () => bot.terminate(), [bot])

  // While the player is choosing a rival, fetch that tier in the background so Play starts at once.
  useEffect(() => {
    if (screen !== 'home') return
    let cancelled = false
    const base = modelsBase(rules)
    void loadManifest(`${base}manifest.json`)
      .then((manifest) => {
        const model = modelFor(manifest, difficulty)
        if (!cancelled && model) return bot.preload(`${base}${model.entry.file}`, model.entry.sha256, model.variant, engineRules(rules))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [bot, screen, difficulty, rules])

  useEffect(() => {
    if (screen !== 'home' || !scrollTargetRef.current) return
    const target = document.getElementById(scrollTargetRef.current)
    scrollTargetRef.current = null
    target?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' })
  }, [screen, reducedMotion])

  async function reviewBid(played: MatchRules, ...[position, bid, rivalBid, evidence]: Parameters<Coach['review']>) {
    const model = await coachModel(played)
    return bot.review(model.url, model.sha256, { position, bid, rivalBid, evidence }, model.rules)
  }

  const closeDialog = () => setDialog(null)
  const updateSettings = (changes: Partial<Settings>) => setPlayerData(saveSettings(changes))
  const rulesSeen = () => setPlayerData(markTutorialSeen())

  function selectDifficulty(next: Difficulty) {
    setDifficulty(next)
    setPlayerData(savePreference(next))
    game.dropLoadError()
  }

  /** Echo plays the standard full game only, so any other rule moves an Echo selection to the Expert. */
  function selectRules(picked: Partial<MatchRules>) {
    const next = { ...rules, ...picked }
    setRules(next)
    if (picked.deckSize) setPlayerData(saveDeckPreference(picked.deckSize))
    if (picked.tieRule) setPlayerData(saveTieRulePreference(picked.tieRule))
    if (picked.prizeOrder) setPlayerData(savePrizeOrderPreference(picked.prizeOrder))
    if (!isStandard(next) && difficulty === 'adaptive') selectDifficulty('expert')
    game.dropLoadError()
  }

  /** Start a new match, asking first if that would resign a saved one. */
  function requestNewGame(deal?: Deal) {
    if (resumable) {
      setPendingDeal(deal)
      setDialog('replace')
    } else {
      void game.start({ deal })
    }
  }

  function dismissChallenge() {
    setChallenge(null)
    clearAddress()
  }

  function returnHome(toPicker = false) {
    scrollTargetRef.current = toPicker ? 'rival' : null
    game.leave()
    setScreen('home')
  }

  /** Go to an online room (plan P7.4). A host's lobby starts with the rules picked on the home page. */
  function openRoom(room: string, open: Open, typedName: string) {
    const saved = loadFriendMatch()
    if (saved?.status === 'playing' && saved.room !== room) {
      setFriendSaved(saved)
      setDialog('friend')
      return
    }
    const name = cleanName(typedName)
    if (name !== (settings.playerName ?? '')) updateSettings({ playerName: name || undefined })
    window.history.replaceState(null, '', roomUrl(window.location.href, room))
    window.scrollTo(0, 0)
    setFriendTable({ link: roomLink(room, name, rules), takeSeat: takeOnlineSeat(room, open) })
    setScreen('friend')
  }

  function rejoin(saved: SavedFriendMatch) {
    closeDialog()
    openRoom(saved.room, 'join', settings.playerName ?? '')
  }

  /** Leave the friend's table (or turn down the invitation) for the home page. */
  function leaveFriend() {
    clearAddress()
    if (friendTable?.link.room) leaveFriendRoom(friendTable.link.room)
    const saved = loadFriendMatch()
    setFriendSaved(saved)
    // The way back to a match that is still going is at the top.
    scrollTargetRef.current = friendTable?.link.room && saved?.status !== 'playing' ? 'friend' : null
    setFriendTable(null)
    setScreen('home')
  }

  function eraseData() {
    const data = clearPlayerData()
    setPlayerData(data)
    setDifficulty(data.preferredDifficulty)
    setFriendSaved(null)
    game.forget()
  }

  /** Closes the dialog, then does what was chosen in it. */
  const chosen = (action: () => void) => () => {
    closeDialog()
    action()
  }

  const withLabels = (node: ReactNode) => <CardLabelContext value={settings.cardLabels}>{node}</CardLabelContext>
  const friendDialog = dialog === 'friend' && friendSaved && <FriendStillWaiting saved={friendSaved} onRejoin={() => rejoin(friendSaved)} onCancel={closeDialog} />

  if (screen === 'watch') {
    return withLabels(
      <WatchMode key={`${watchSeats.left}-${watchSeats.right}-${watchRun}`} left={watchSeats.left} right={watchSeats.right} onNewDeal={() => setWatchRun((count) => count + 1)} onExit={() => setScreen('home')} />,
    )
  }

  if (screen === 'invite' && invitation) {
    return (
      <>
        <FriendInvite room={invitation} playerName={settings.playerName ?? ''} onJoin={(name) => openRoom(invitation, 'join', name)} onDismiss={leaveFriend} />
        {friendDialog}
      </>
    )
  }

  if (screen === 'friend' && friendTable) {
    const recordResult = (room: string, seat: Seat, friend: string, result: GameResult) => setPlayerData(recordFriendMatch(friendSummary(room, seat, friend, result)))
    return withLabels(
      <FriendMatch link={friendTable.link} takeSeat={friendTable.takeSeat} settings={settings} onSettingsChange={updateSettings} onRulesClosed={rulesSeen} onExit={leaveFriend} reviewBid={reviewBid} onFinished={friendTable.link.room ? recordResult : undefined} />,
    )
  }

  if (screen === 'game' && match) {
    return withLabels(
      <BotTable key={game.number} bot={bot} game={game} match={match} difficulty={difficulty} settings={settings} onSettingsChange={updateSettings} onRulesClosed={rulesSeen} onLeave={() => returnHome()} />,
    )
  }

  if (screen === 'results' && match) {
    return withLabels(
      <ResultsScreen
        match={match}
        difficulty={difficulty}
        daily={game.daily}
        dailyResult={game.daily ? playerData.daily.find((item) => item.date === game.daily) : undefined}
        unlocks={game.unlocks}
        review={review}
        labels={settings.cardLabels}
        loading={game.loading !== null}
        failed={game.failed !== null}
        onPlay={(deal) => void game.start({ deal })}
        onHome={() => returnHome(true)}
      />,
    )
  }

  return withLabels(
    <HomeScreen
      data={playerData}
      today={dailyKey()}
      difficulty={difficulty}
      rules={rules}
      onDifficulty={selectDifficulty}
      onRules={selectRules}
      loading={game.loading}
      failed={game.failed}
      resumable={resumable}
      challenge={challenge}
      friendSaved={friendSaved}
      online={Boolean(relayUrl())}
      watchSeats={watchSeats}
      onWatchSeats={(left, right) => setWatchSeats({ left, right })}
      onWatch={() => { setWatchRun((count) => count + 1); setScreen('watch') }}
      onPlay={requestNewGame}
      onGuided={() => void game.start({ guided: true })}
      onResume={() => { if (resumable) void game.start({ resume: resumable }) }}
      onResign={() => setDialog('resign')}
      onDismissChallenge={dismissChallenge}
      onRejoin={rejoin}
      onOpenRoom={openRoom}
      onTutorial={() => setDialog('rules')}
      onSettings={() => setDialog('settings')}
      onAbout={() => setDialog('about')}
      onReset={() => setDialog('erase')}
    >
      {dialog === 'rules' && <Tutorial onClose={chosen(rulesSeen)} />}
      {dialog === 'settings' && <SettingsDialog settings={settings} onChange={updateSettings} onClose={closeDialog} />}
      {dialog === 'about' && <AboutDialog onClose={closeDialog} />}
      {dialog === 'replace' && resumable && (
        <ReplaceMatch
          saved={resumable}
          onReplace={chosen(() => void game.start({ resigning: resumable, deal: pendingDeal }))}
          onResume={chosen(() => void game.start({ resume: resumable }))}
          onCancel={closeDialog}
        />
      )}
      {dialog === 'resign' && resumable && <ResignMatch saved={resumable} onResign={chosen(() => game.resign(resumable))} onCancel={closeDialog} />}
      {dialog === 'erase' && <EraseData onErase={chosen(eraseData)} onCancel={closeDialog} />}
      {friendDialog}
      <UpdateNotice />
    </HomeScreen>,
  )
}
