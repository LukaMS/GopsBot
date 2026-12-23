# Progress log

The task list and order live in [`IMPROVEMENT_PLAN.md`](IMPROVEMENT_PLAN.md). This file records what was done, what was learned, and anything a later session needs to know. Add an entry after every task.

## Status (2026-12-23)

- **Done:** 0.1–0.4, 1.1–1.8, 2.0–2.7, 3.1–3.10 (all of Phase 3), 4.1, 4.2, 4.3, 4.4, 4.5, 5.1–5.5, 6.4, 6.8, 6.1, 6.3, 6.2, 6.9, 6.6, 6.5, 6.10, 6.11, 6.7 (variants: quick games, ties discard, open hand), 6.12 (discard ladders calibrated), 6.13 (variant models load on demand), 6.14 (the coach grades against the rival faced), 6.15 (the coach marks flat rounds and says how readable the player was), 7.1 (the friend-match protocol and session), P7.2 (the table against a friend, between two tabs of one browser), P7.3 (online rooms: the relay and its client; not deployed yet), P7.4 (the lobby, invite links and rematches), P7.5 (a friend match survives reloads and drop-outs), P7.6 (friend matches have a full results page, a coach's review and a record of their own), P7.7 (a friend match draws its prizes round by round, so neither browser knows the order), P7.9 (a room holds 2,000 messages), P7.10 (the relay vouches for a claimed win), P7.8 (the relay is online, and the user played a match between two devices).
- **Second review on 2026-12-12** (see its log entry and §2b of the plan): the open tasks were reordered so strong bots reach the browser first, 1.7 was rewritten and moved after 2.3, and 2.0, 2.6, 5.4 and 5.5 were added. Five storage and loading bugs were fixed.
- **The browser now ships the 2.3 tiers** (persona Beginner, PPO-mix Casual and Skilled, exploiting-search Expert); each beats the one below about 0.75 head to head.
- **Phase 8, the release, is built** (P8.1–P8.4). Open: the owner's choice of a licence (P8.5).
- In §3 of the plan the open tasks are listed in execution order, in the format of `CONTROL_CENTER.md` since 2026-12-21; §5 has the order at a glance and the memory the heavy commands need.
- **Pushed:** everything up to 7.1 (`8f3d615`) is live. From 2026-12-21 finished work ships by itself (`scripts/ship.mjs`), so `origin/main` is the current state. `main` is the GitHub default branch; the old `master` (the init commit only) was deleted on 2026-12-16.
- **Repo:** `origin` = https://github.com/LukaMS/GopsBot. Every push to `main` runs CI and deploys to GitHub Pages at https://lukams.github.io/GopsBot/.

## Key findings so far

- **The v1 bots are weak.** `training/reports/league-release-v1/league.md` is the baseline:
  - Expert ranks 4th of 11 (+390 Elo vs random = 0) and loses to the human-proxy heuristic `noisy-match` (0.47) and to `match-prize` (0.44).
  - Beginner is indistinguishable from random (+1 Elo, 0.51 head-to-head).
  - Lowering the sampling temperature doesn't help.
  - Any new model must beat this report.
- **Even short training now beats v1.** 200 updates × 256 games (51k games, about 50 s on CPU) give policies at about +410 Elo. They beat v1 Expert 0.63–0.72 and edge out `match-prize` (0.51–0.57). See the 1.2 entry.
- **Targets for the retrained policy (1.6):** ≥ 0.75 vs `match-prize`, ≥ 0.95 vs `random`, ≥ 0.85 vs old Expert.
- **13-card result (1.6):** no bot met all three targets, and the bots don't form a ladder. The search bot beats every PPO checkpoint tested (0.53–0.56) and every other bot, but narrowly, and barely punishes weak play (0.82 vs random). The best PPO checkpoint (`ppo-deck13` update 350) scores 0.79 / 0.86 / 0.75 vs match-prize / random / old Expert. More PPO training doesn't help: it cycles, and later checkpoints beat earlier PPOs while doing worse against most other opponents.
- **Exploitability at 13 cards (0.3):** a fresh agent trained for 154k games scores 0.88–0.99 against every PPO bot and 0.96 against old Expert, but only 0.467 against the search bot. Search is the only bot here with no exploitable weakness the probe can find, so it should be the base for Expert.
- **Env speed:** the reference env runs about 1.5k games/s on this CPU. `VectorGOPSEnvironment` (1.1) runs 100–150k games/s (`python -m training.gops_rl bench-env`).
  - The full 11-agent, 3,000-game release league now takes **7 s** (it was 278 s).
  - A PPO rollout of 1,024 games now runs at about **14k games/s** (it was 1.2k). Torch policy sampling is now the bottleneck, not the env.

## Log

### P8.4 Release hardening (2026-12-23)

- **When things go wrong:** `CrashGuard` shows a way back when drawing the app fails, and can erase damaged data. A page without JavaScript says so.
- **Updates:** the service worker still waits until the old version is closed, but the home page now offers a reload (`src/offline.ts`, `UpdateNotice`). An installed app looks for a new version at most once an hour, when the player comes back to it.
- **About and privacy:** a dialog from the footer. If what the app stores or sends changes, change its text too. `vite-plugin-licenses.ts` writes `licenses.txt`; a new runtime dependency must be added to its list.
- **`App.tsx`** now only decides which screen is shown. A match against a bot lives in `useBotMatch`, its table (hints and tips) in `BotTable`, the questions on the home page in `HomeDialogs`.
- **WebKit** is in CI (project `mobile`). It found two things: Safari doesn't focus a clicked button, so closed dialogs didn't return to theirs, and a key pressed in the first milliseconds at the table was lost. One test is skipped there, because Playwright's offline mode doesn't cut WebSockets in WebKit.
- **Version:** `web/package.json` is what the site shows. Raise it together with `CHANGELOG.md`.

### P8.3 A review of your bids that can be trusted (2026-12-22)

- **Why the old grades were wrong:** they measured a bid against the rival's secret odds for that round. Best play gives away as much on that measure as loose play does, so they said little about the player.
- **What counts as an error now:** another card was better by at least 3 points of win chance both against perfect play and against what the rival could be expected to bid from its *earlier* bids (the Expert's opponent model, turned round). One grade (Good, Inaccuracy, Mistake, Blunder), one list, chances as "from 62% to 48%". Bots and friends are reviewed the same way.
- **Perfect play isn't one mix.** Near-perfect mixes are many, and which one the solver returns turns on tiny errors; that made the loss of a bid three times as noisy as the values behind it. A bid is now held against the mix that is kindest to it (`kindestValue` in `bot/analysis.ts`).
- **`bot/exact.ts`** solves seven cards in about 0.25 s, nine when the prize order is known. It is the coach's own: the bots keep `endgame.ts`, which must repeat Python's choices. An error at eight cards is confirmed exactly, which takes a few seconds and is rarely needed.
- **What loose players are told instead:** that their next card is easy to guess (the pattern), and where the rival's was (missed reads, from round 4). The reads aren't shown against Sable and Echo: they adapt, and the reads were no better than a coin there.
- **Checked:** `training/reports/coach-v4/`, with `scripts/bench-coach.mjs` (`--check` for the comparison with exact numbers).
- **Removed:** `replayMixes`, the worker's `mixes` request, `readability.ts`, flat rounds and "Missed chance".
- **The layout test now waits for the web fonts.** They are wider than the fallback, and sideways phones had the first button below the edge once they had loaded.

### P8.2 Home, results and record: layout and wording (2026-12-22)

- **Files:** `App.tsx` keeps the state; `HomeScreen`, `RecordSection` and `ResultsScreen` draw it. The home page's styles are in `web/src/home.css`. `game/deal.ts` says which rules a deal is played with, which was worked out in four places before. The three rules picked on the home screen are one value (`rules`).
- **Phones:** the links to Rivals, Friends, Daily, Watch and Record are in the first screen and stay at the top while the page scrolls. The home page is about half as long as it was (rivals in rows, achievements in two columns, no round table). A phone held sideways has its own layout.
- **Results:** score, one sentence, what to do next, then the review. Links to share and the round table come last.
- **Words:** a rival is called by name, with the level beside it ("Pip, Beginner"; "Play Pip"). "Forfeit" is now "Resign" everywhere, "Open hand" is "Open order" (the code and the bots' files still say `open` and `open-hand`), and an error says what to do; the technical reason goes to the console.
- **The record's numbers are hidden until there is a full game,** so a player of quick games sees only the line about those.
- **Tests:** `e2e/layout.spec.ts` now also covers the home page (first visit and full record), the rules, the settings, the results with a review, and watch mode, at all eleven sizes.

### P8.1 The table on every screen, and fair online play (2026-12-22)

- **One screen, always.** `web/src/table.css` holds everything about the table (taken out of `styles.css`). The page is `100dvh` high. The score bar, the hand and the bid button take what they need; `.prize-zone` gets the rest and is a size container, so the cards on the board are sized from the space that is really there. A hint or a "disconnected" note makes the board smaller and never moves the hand. If a screen is too small even for that, the page scrolls instead of cutting anything off.
- **Sizes:** 320×568, 360×560, 375×553, 390×664 and 430×932 upright, 667×331 and 844×340 sideways, and four larger ones. **390×844 isn't a size any phone browser shows**; with Safari's bars an iPhone 13 has 390×664. Check that one.
- **A phone held sideways** has the board on the left and the hand on the right.
- **Helpers:** the setting is now `helpers`, off by default. Old saves have `countingAids: true` for everyone who ever changed any setting, so it is ignored, and everyone starts with the helpers off.
- **Online:** a friend's table (`fair` in `GameTable`) has no rival's hand, prize strip or ledger, whatever the settings say, and the settings say why. It does say what was bid in the last round. The full list is there after the match. Because there is no ledger, `data-rounds-played` on `main.game-shell` says how far a match is; the tests use it.
- **The ledger stays in bot matches**, helpers or not: it is the record of the match, behind a button on phones.
- **Lobby:** "Ready" is in a bar that stays at the bottom of the screen, and names have a line to themselves. On a phone with a share sheet "Share link" is the main button.
- **Under the notch:** `viewport-fit=cover` is on, so every full page pads itself with `env(safe-area-inset-*)`.
- **Tests:** `e2e/layout.spec.ts` measures each screen (sideways scroll, cut-off or overlapping controls, touch targets under 44 px, small text, the table's fit). Unit tests run in plain Node unless a file starts with `@vitest-environment jsdom`: 17 s instead of 58 for all 459.
- **The e2e port** can be moved with `GOPS_E2E_PORT`, and `ship.mjs` picks a free one itself. Another project on this computer uses 4173.

### The relay is online (P7.8, 2026-12-22)

- The user deployed it to `https://gops-relay.gopsarena.workers.dev`. The repository variable `VITE_RELAY_URL` holds that address, and the site was rebuilt with it, so "Play a friend" is on the live site.
- **Checked on the deployed relay:** it is the version with P7.9 and P7.10 (a limit of 2,000, and `away` counted 4.0 s for a seat left for 4 s), it lets the site in and refuses another origin.
- **Checked on the live site:** a whole 7-card match from the room's link to the result, between a desktop browser and one with a phone's screen, both on this computer. The scores and the seven saved prizes agree, with no page errors.
- **Two real devices:** the user played a match between two devices on the live site and it worked, which completes P7.8. Which browsers and networks they used isn't recorded, so Safari still counts as untested.

### P7.10 The relay vouches for a claimed win (2026-12-22)

- **The problem:** the claiming browser measured the friend's two minutes, and nothing in the log proved them, so a modified browser could claim while the friend was there.
- **The stamp:** the relay stores with each log entry how long the other seat had been gone when it arrived (`away`, in ms). It is 0 while the seat is connected or was never taken. Both browsers, and anyone who replays the log later, read the same number. The relay still knows no game rules.
- **It counts from the sender's own connection if that is later.** If the relay restarts or the sender drops out, both players lose time through no fault of the other. The page counts the same way, so its offer never comes before the relay agrees.
- **The claim:** `session.ts` accepts one only if `away` is at least `CLAIM_PROOF_MS` (1:55; the page offers it at 2:00). Otherwise it changes nothing and isn't a fault. The page then goes on waiting and offers again two minutes later.
- **Protocol version 5:** `claim` lost its `after` field, and the session its `heard`. If the friend was back at all, `away` is near zero. A claim that was resent after a lost connection is void for the same reason.
- **The log's table has a new column.** The relay has never been deployed, so there is nothing to migrate. Rooms kept by a local `wrangler dev` from before it won't take new messages; use a new code.
- **Known limit:** a connection that dies without closing is noticed by the relay after 2.5 to 3.5 minutes, and the two minutes start then. That is how the page has always counted.
- **Tests:** 457 unit tests, 19 relay tests and 118 e2e runs on the two projects. In `e2e/online.spec.ts` a page whose clock was put forward two minutes claims and gets nothing, and the match goes on. The honest claim there lets the relay's own times run a hundred times as fast (`hurryRelay`) instead of waiting.
- **No screenshots:** the banner's two texts are the old ones.

### P7.9 Room for a long evening of rematches (2026-12-22)

- **The limit is 2,000 messages a room** (it was 500, about 8 full matches). A 13-card match takes 59 and a 7-card one about 35, so that is about 33 or 57 matches. A room is used up only by what is played in it; one that rests for a day is deleted as before.
- **Why not more:** speed isn't the reason. A full replay with everything the page does for each entry took 67 ms for 2,000 entries and 143 ms for 5,000 on this computer. But a reload hands every finished match in the room to the record, which knows a match only while it is among its newest 100. With 5,000 messages a room could hold some 140 short matches, and the oldest would come back as new ones.
- **No match is cut off by the limit:** the relay says its `limit` in `welcome`, so the browser doesn't keep a copy. Once fewer than `MATCH_ENTRIES` (100) are free, the result card offers no rematch and says that the room is used up. A request that is already in the log can still be accepted.
- **Free plan (read on 2026-12-22):** 100,000 rows written and 5 million read a day, 5 GB in all and at least 1 GB a room. A full room is well under 1 MB of messages.
- **Known limit:** a match resigned at once takes only 8 messages, so a room where people mostly resign could still pass 100 matches, and a reload would then count the oldest again.
- **Tests:** four new unit tests; the relay's limit test now fills the log directly.

### P7.7 Deal the prizes round by round (2026-12-22)

- **The problem:** under a hidden order both browsers worked out the whole prize order from the joint seed before round 1, so a friend could read it in the developer tools.
- **The fix:** each next prize is drawn from the two nonces that open the round's bids. A bid's commit already sealed its nonce, so there are no new messages. Until both bids are open, one of the nonces is in the other browser only, and neither player could choose theirs knowing the other's. The first prize comes from the two seed halves the same way.
  - `drawPrize` (`net/protocol.ts`): SHA-256 of the match id, the round and both secrets (host's first); its first 32 bits, modulo the prizes left, pick from them in ascending order.
  - `PROTOCOL_VERSION` is 4. The relay didn't change. Two players on different versions are told to reload, as before.
  - An open hand still deals from the joint seed, since its order is face up anyway.
- **The engine:** the rules and the seeded deal are as they were, so there is no new fixture and nothing to change in Python. `startDrawnMatch` starts a match marked `drawn`, whose `remainingPrizes` are ascending instead of in order. `applyBidPair` takes the next prize as an optional argument and throws if a `drawn` match isn't given one, so nothing can fall back on the seed unnoticed.
- **Rebuilding a match:** use `dealOf(match)` and `replayRound(state, match)`, never `startMatch(match.seed, …)`, for a match that may be `drawn`. The coach, `readPlayer`, the guest's view and the friend table do. For a hidden friend match `seed` now only names the deal.
- **The record:** a hidden friend match is saved with `prizes`, the prizes turned over. `replayFriendMatch` (`game/friends.ts`) plays an entry again, from `prizes` or, for older entries and open hands, from the seed. On loading, an entry that can't be replayed keeps its result and loses `seed`, `prizes` and `bids`.
- **Known limit:** the player who opens second can work out the round's result and the next prize a moment before the other. Their bid is sealed by then, so all they could do with it is stop playing.
- **Tests:** 450 unit tests (10 new) and 116 e2e runs on the two projects. One test holds everything the host knows fixed, its own opened bid included, and varies only the nonce the guest has yet to open: all 12 prizes left can come next. The room-to-rematch e2e test checks that both records hold the same seven prizes.
- **Also fixed, a flaky test:** `relayTransport.test.ts` failed for about a third of the random retry delays, because its `nextAttempt` ran 15 s on and an attempt times out after 10. It now stops when the attempt starts, and the file passes at eight fixed delays from the shortest to the longest.
- **No screenshots:** nothing on the screen changed.

### P7.6 Friend results, record and coach (2026-12-22)

- **What it is:** a finished friend match now gets the same look back as a bot match, with the friend's name in it: score chart, key moments, coach and round table. It is saved, and the home record has a "Friends" block by name.
- **The record:**
  - `friendMatches` in `gops.player-data.v1` keeps the newest 100. The schema stays v1, and older saves simply have none. `game/friends.ts` makes the entries, checks them on loading and builds the table.
  - As in the engine, `human` is the player and `bot` the friend. `by` says `resign` or `claim` when a match wasn't played out; the table shows those as "incl. 1 cut short".
  - A match is saved as soon as the last bids are in, before the last reveal. Its id is the room, the match number and the seed, so a reload of the result doesn't count it twice.
  - Nothing else reads the list: the rating, achievements, tier stats, habits and Echo see bot matches only. The home heading ("6 matches at the table") does count friend matches, and a line under it says so.
- **The coach:** two buttons choose whose bids to review, and both reviews are kept while the result is open. The grades are against perfect play, and the text says why. The Expert's network for the match's rules loads only when a review is asked for.
- **Choices worth knowing:**
  - Matches at `?friend=local` aren't saved, because both tabs share one record. The result says so.
  - A match resigned before its first bids counts, unlike a bot match, since the friend's screen shows a win. It has nothing to look back on, so the chart and the coach are left out.
  - Friends are told apart by name only: capitals don't matter, and two friends with one name share a row.
- **Known limit:** a match that ends while the player is away (a claim) reaches their record only when they open the room again, which the relay keeps for a day.
- **For P7.7:** a saved match replays from its seed and bids. Without a joint seed the entry needs the prize sequence.
- **Also fixed:** the key moments said "beat a A"; they now say "an A", and "an 8".
- **Tests:** 440 unit tests (14 new) and 116 e2e runs on the two projects. The room-to-rematch test in `e2e/online.spec.ts` now also checks both players' saved matches, a reload, the review of both players' bids, and the Friends block.
- **Screenshots checked** at 1366×860 and 390×844 with 16-character names.
- **Gotcha:** a name in an `inline-block` span followed by "’s bids" is read out with a space between them, so that button has an `aria-label`.

### P7.5 Drop-outs, reloads and resume (2026-12-22)

- **What it is:** a friend match survives a reload, a lost connection and a closed tab, with a sealed bid intact. When a friend disconnects, the match pauses, and after two minutes the win can be claimed.
- **What is saved:** `gops.friend-match.v1` holds one room: the last one this browser took a seat in, with its seat token, the player's seed half, the sealed bid and its nonce, and a summary for the home screen. It is written at every change of the session, before the message that depends on it is sent, and dropped after a day or once the relay says the room is gone.
- **Coming back:**
  - A reload at `?room=CODE` goes straight to the seat, with no invitation. The home screen has a "Rejoin match" banner, or "Back to the room" for a lobby that wasn't left on purpose.
  - A bid that was saved but never reached the log is sent after the reload with the same card and nonce. It can't be changed.
  - A player who comes back after both asked for a rematch is dealt in without another "Ready".
  - While a friend match is going, opening another room asks the player to finish or resign it first.
- **Friend away:** a drop-out shows after 1.5 s, so a reload normally passes unnoticed. Then nobody can bid until they are back. "Keep waiting" brings the offer again after two more minutes. The time starts over after this browser's own connection was down.
- **Offline:** the table says so, reconnects automatically, and offers "Back to home", which isn't a resignation. A room that can't be reached says so after 5 s and is tried until it answers.
- **Protocol version 3, a new `claim` message:** it names the last log entry the player had seen, and is void if the friend sent anything after that. `outcome.by` is then `claim`, which P7.6 has to handle in the record. The relay didn't change.
- **Transport changes:** `onPresence` now tells a new listener at once whether the friend is there, so a player who arrives while they are away knows. `onConnection` reports this browser's own connection, and the browser's `offline` event counts as a lost connection without waiting for a ping.
- **Known limits:**
  - **A claim isn't proven.** Presence isn't in the log, so a modified client could claim a win while the friend is there. The relay would have to vouch for the absence; that is a separate task in Control Center.
  - Opening the room's link in a second tab of the same browser takes the seat over from the first tab, because both share the saved seat. To play against yourself, use a private window or `?friend=local`.
  - `?friend=local` isn't saved: its log lives in the host's tab.
  - "Finish now" has to be pressed again after a reload.
- **Tests:** 426 unit tests (42 new) and 116 e2e runs on the two projects (8 new). A reload is tested at seven points of a round from both seats, each played on to the end. Four new tests in `e2e/online.spec.ts` go through the real local relay: reloads with a bid on the table, a closed page and "Rejoin match", a claim, and no network.
- **Screenshots checked** at 1366×860 and 390×844 with 16-character names: both banners, the claim and its result, the home banner and the dialog.

### P7.4 Lobby, invite links and rematch (2026-12-22)

- **What it is:** "Play a friend" on the home screen makes a room with a 6-character code, or joins one by its code. The host sends the link, picks the rules while the guest watches them change, and the match starts when both have pressed Ready. Afterwards both can ask for a rematch.
- **Not on the live site yet:** the section (and its link in the top bar) shows only in a build with `VITE_RELAY_URL`, so it appears with P7.8. Until then a `?room=` link says online play isn't set up.
- **Trying it by hand:** `npm run dev --prefix relay`, then the web app with `VITE_RELAY_URL=http://127.0.0.1:8788`. `?friend=local` still opens a table between two tabs, with the same lobby.
- **The screens:** `FriendSection` (home), `FriendInvite` (what a link opens; it takes no seat until "Join the room"), `FriendLobby`, and the result card in `FriendMatch`. The home screen's pickers moved to `RulePickers.tsx`, and the copy button to `CopyLink.tsx`, which offers the device's share sheet where there is one.
- **Protocol version 2, a new `ready` message:**
  - In version 1 a player's "Ready" was never sent, so the other couldn't see it, and a guest could be dealt rules changed after they agreed.
  - `ready` names the log entry of the rules it agrees to (`rulesSeq`). A change of the rules takes back both; a "ready" that crossed a change on the wire doesn't count; a change that crossed the second "ready" is ignored. The deal needs both.
  - The relay didn't change, so this needs no new deploy.
- **Rematch:** both asking is a yes to the same rules, so `FriendMatch` sends "ready" by itself and the cards are dealt at once. The protocol would allow new rules between matches; the screen doesn't offer it.
- **Codes:** `isRoomCode` now takes only 6 characters of the 32 without 0, O, 1 and I. The field also reads small letters, spaces, dashes and a pasted link. `create` and `join` are sent to the relay, so a wrong code says there's no such room and makes none.
- **Seats:** the seat's token stays in memory while the page is open, so leaving a room and typing its code again gives the same seat and the same rules.
- **For P7.5:**
  - A reload still loses the seat. A host who reloads in the lobby gets the invitation to their own room and would join it as the guest.
  - "Ben isn't connected right now" comes from the relay's presence events. A player who arrives while the other is already away isn't told.
- **For P7.6:** the result card is still minimal.
- **The relay's limit of 500 messages** is unchanged (there is a separate task for it). When it is reached after a match, the result stays and the card says there is no rematch in this room.
- **Tests:** 384 unit tests (21 new). `e2e/online.spec.ts` goes from creating a room to a rematch in two browsers, at both sizes, with two lost connections, a third visitor refused, and axe on every new screen; it also covers typed, mistyped and unknown codes. The P7.2 tests now press Ready first; nothing else in them changed but the "Leave" button's name.
- **Screenshots checked** at 1366×860 and 390×844 with 16-character names. The lobby's first version put Ready below the fold on both; it is on the first screen now.
- **Gotcha:** a column flexbox with `flex-wrap: wrap` made Chromium give the rule options 15 px of empty space. The pickers use `nowrap` in a column now, on the home screen's phone layout too.

### P7.3 Online rooms: the relay and its client (2026-12-22)

- **What it is:** two people in two browsers can play a whole match at `?room=CODE`, through a relay in `relay/`. **It isn't online yet:** that is P7.8, and until then the live site says online play isn't set up. Nothing on the home screen links to it (P7.4).
- **Trying it by hand:** `npm run dev --prefix relay`, then the web app with `VITE_RELAY_URL=http://127.0.0.1:8788`. Open `/?room=ABC234&name=Ana&cards=7` and, in another browser, `/?room=ABC234&name=Ben`. The first is the host and sets the rules, with the same parameters as `?friend=local`.
- **Cloudflare's terms, checked first:** Durable Objects are on the free plan with SQLite storage only: 100,000 requests, 100,000 rows written and 13,000 GB-s a day. Idle hibernated sockets cost nothing, and going over a limit makes requests fail rather than cost money. Their pages don't say whether an account needs a card.
- **The relay** (`relay/src/room.ts`):
  - A visitor brings a secret token, sent as a WebSocket subprotocol so it stays out of addresses and logs. The first token gets the host's seat and the second the guest's; a token always gets its own seat back, and the newest connection wins.
  - Every message has the sender's own id. A message sent twice is logged once, so the client can resend after a lost connection without causing a `repeated` fault.
  - A browser can't read why a handshake was refused, so the relay accepts and closes with a code (`CLOSE` in `frames.ts`).
  - `open=create|join` tells a new room from an existing one, and a mistyped code stores nothing. P7.4 needs both; the app doesn't send them yet, except that a reconnect only joins.
  - Besides the 24-hour deletion, the alarm runs each minute while someone is connected and drops connections silent for 150 s (a phone that lost its network), so P7.5 gets its "left" event.
- **The client** (`net/relayTransport.ts`): retries after 0.5 s, doubling to 15 s, or at once when the network or the tab comes back; pings every 25 s; gives up the first connection after 15 s. `RoomTransport` has a new optional `ended`, for a room that closes under the players.
- **Bug found by the e2e test, not the relay's own tests:** nothing answers a browser's close for a hibernating socket, so the browser never saw its connection end. The relay now answers it.
- **For P7.4 and P7.5:**
  - The limit of 500 messages is about 8 matches of 13 cards in one room (some 57 messages each), then "This room is used up". Rematches need to handle that, or the limit has to go up before the deploy.
  - Leaving keeps the seat, and a reload loses it (the room says it's full), because the token is only in memory.
  - While the player's own connection is down the table shows nothing; the client just retries.
- **Tests:** 16 relay tests inside Cloudflare's local runtime (hibernation and the alarm included), 20 new unit tests (363 in all), and `e2e/online.spec.ts`: two separate browsers play 7 cards through a local relay at both sizes, one of them cut off twice, and a third is turned away. Playwright starts the relay on port 8788, and CI runs all of it.
- **Screenshots checked** at 1366×860 and 390×844, with axe clean: waiting for the friend, a full room, and online play not set up (from a build without the address).
- **Gotchas:**
  - `wrangler` is pinned to 4.165.0, because newer ones need Node 22.19 and this computer has 22.13.
  - npm 10 crashes when it makes `relay/package-lock.json` (`reading 'edgesOut'`), but installs from it fine. To change a relay dependency, use `npx npm@11 install`.
  - `npm audit` reports problems in wrangler's local tools. The deployed relay has no dependencies.

### P7.2 The table against a human rival (2026-12-22)

- **What it is:** `?friend=local` opens a table shared by two tabs of one browser. The first tab is the host, the second the guest, and the match starts when both are there. A third tab is told both seats are taken. Nothing on the home screen links to it yet (P7.4).
- **Trying it by hand:** open `/?friend=local&cards=7&name=Ana`, then press "Open the second tab". The host's address sets the rules with a challenge link's `cards`, `ties` and `order`; `name` sets that tab's name (default "Player 1" and "Player 2").
- **The split:**
  - `components/GameTable.tsx` is the table for either rival: it shows the match it is given and reports bids. It owns the selected card, the keyboard, the ledger sheet and its dialogs. All its markup came out of `App.tsx`.
  - `components/useReveal.ts` is the one reveal sequence (flip, settle, skip, sounds), used by both flows.
  - `App.tsx` keeps the bot flow. `components/FriendMatch.tsx` is the friend flow and has its own state, so the code that saves bot matches never sees a friend match.
  - `net/localRoom.ts` reads the link and hands out the seats with Web Locks, which the browser frees when a tab closes. `FriendMatch` takes its seat through a `takeSeat` function that returns a room, seat, transport and release; P7.3 can pass one for the relay.
- **How the screen follows the session:** the session can be a round ahead of the screen (the friend may bid again during my reveal). `FriendMatch` shows one round at a time and holds "has bid" back until the reveal is over.
- **Finish now:** `FriendSession.finish()` bids the lowest card in this round and each later one, and refuses while the result is open. The finishing player gets no reveals; the friend keeps theirs, or finishes too.
- **Resigning:** the Resign button and the GOPS button ask the same question. P7.2 has a small result card with the winner, score and reason; the chart, key moments and round table are P7.6.
- **Bug fixed on the way:** under "ties discard", "Finish now" against a bot could be offered and do nothing, because the button counted the discarded points and the action didn't.
- **Tests:** 343 unit tests (15 new: the table over an in-memory room, `finish`, the link and the seats). `e2e/friend.spec.ts` has three tests in both projects, at 1366×860 and 390×844: a full 7-card match with the same result in both tabs, axe clean, reduced motion on one side, no model requested and the bot's saved match and record byte for byte unchanged; finishing early; and resigning with a third tab turned away. All 102 e2e tests pass; none of the 96 earlier ones was changed.
- **Screenshots checked** at both sizes with a 16-character name: the lobby, waiting, has bid, a tie, a carried pot, finishing and the result.
- **Known limits, for P7.5:**
  - A closed or reloaded tab isn't announced; the other player waits and can resign. If the host's tab reloads, its log is gone and both tabs must reopen the link.
  - A guest who reloads after bidding has lost the sealed card. The tab says so and offers to resign.

### Finished work ships by itself (2026-12-21, not a plan task)

- **Why:** the user asked for committing, pushing and merging to be automatic. Control Center has a Merge button but no automatic merge or push.
- **What:** `scripts/ship.mjs`, which Claude runs at the end of a task (the steps are in `CLAUDE.md`, "Shipping").
  - It refuses uncommitted files, merges the newest `main` into the branch, and runs the checks the changed files need, one at a time: lint and unit tests, the relay's tests once it exists, the Python tests for `training/` or `contracts/`, and the build with the e2e suite. A change to documents only needs none.
  - Then it pushes to `main` (never forced), fast-forwards the local `main` and deletes the `cc/` branch. If anything fails, nothing is pushed or merged.
  - `--ci` waits for GitHub's checks and the deploy; a failure there leaves the previous version of the site up. `--all` forces every check and `--dry-run` changes nothing.
- **Tests:** eight cases on throwaway repositories: a branch, uncommitted files, a conflict and its fix, a failing check, a separate work folder, a commit on `main`, nothing to ship, and a rejected push.
- **Not verified:** a whole dashboard run ending in a ship; P7.2 will be the first.

### Plan: the open tasks in Control Center's format (2026-12-21, not a plan task)

- **What changed:** 7.2–7.7 are now `P7.2`–`P7.7`, checkbox headings with **Deps**, **Files**, **Load**, **Parallel** and **Model** fields, as `CONTROL_CENTER.md` describes. The work in them is the same. `CLAUDE.md` and the `/next` skill follow the new format. Done tasks were left as they are.
- **Problems fixed in the tasks:**
  - Their design notes never reached Claude in a dashboard run: for a list task Control Center passes on only the checkbox line. A heading task passes on everything under it (up to 3,000 characters).
  - Nothing recorded that they build on each other. Now P7.3 needs P7.2, P7.4 needs P7.3, P7.5 and P7.6 need P7.4, and P7.7 needs both.
  - 7.3 couldn't be finished without the user's Cloudflare account, so the deploy and the check on the live site are now P7.8, a task for the user.
  - 7.7 said to ask the user first; it now has a `⏸` line, which pauses it until they answer.
  - The e2e suite uses the fixed port 4173 and, outside CI, reuses a server already on it. Two runs at once could test each other's build, so the tasks are **Parallel: no**.
- **Memory, measured on this computer (15.4 GB usable):** the unit tests peak at 2.3 GB (29 s) and the e2e suite on chromium and mobile-chromium at 3.4 GB (115 s, 51 processes), counted as private memory of the whole process tree. The computer had 2.7 GB free beforehand and 0.6 GB at the lowest point. So every open task is `high CPU, high memory`. The relay (P7.3 on) isn't built, so its share isn't measured.
- **Gotcha, renaming a task:** Control Center would have orphaned the old tasks. The IDs were changed through a short-lived in-between version of the plan, a table with the new ID beside the old text, which it matches by the old text and then remembers by the ID.
- **Checks:** 328 unit tests and 96 e2e tests passed during the measurement. No code changed.

### 7.1 Friend-match protocol and session (2026-12-17)

- **What it is:** the rules for two people to play one match from two browsers, with neither browser trusted. It's pure TypeScript under `web/src/net/`, tested over an in-memory room. Nothing in the app uses it yet; 7.2 wires it to the table.
- **Files:**
  - `protocol.ts`: `PROTOCOL_VERSION` = 1. The messages are `hello` (version, name of at most 16 characters with no control or text-direction characters), `rules`, `seed-commit`, `seed`, `commit`, `reveal`, `resign` and `rematch`. `parseMessage` returns `null` for anything else. It also has the hashes (`bidCommitHash`, `seedCommitHash`, `dealSeed`) and `newSecret` (128 random bits from `crypto.getRandomValues`).
  - `session.ts`: the reducer. `step(state, entry)` and `replay(room, log)` build the shared `SessionState` (status `lobby`, `playing`, `finished` or `fault`), which is the same in both browsers. `viewSession(state, seat, secrets)` gives one player's view: phase `lobby`, `bidding`, `waiting`, `revealing`, `finished` or `fault`. In that view's `match` the player is in the engine's `human` seat. `engine.ts` is unchanged: the shared match keeps the host as `human`, and the guest's view replays the bids with the seats swapped.
  - `friendSession.ts`: `FriendSession`, one player's side. It reduces the log as it arrives and does the protocol's chores itself (the hello, the seed exchange once the player is `ready()`, the reveal once both bids are sealed). The player's own moves are `setRules` (host), `ready`, `bid`, `resign` and `rematch`. It acts only after the transport's backlog has arrived, so a reconnect resends nothing. Listeners run before a message that depends on a new secret is sent, so 7.5 can save the secrets first.
  - `transport.ts`: the `RoomTransport` interface (`ready`, `send`, `onMessage(entry)`, `onPresence`, `close`). `MemoryRoom` is for tests: it delivers asynchronously, round-trips every message through JSON, and its `post(seat, body)` lets a test play a cheating rival. `connectBroadcast` serves two tabs: the host's tab keeps the log and numbers the guest's messages, and the guest resends anything not yet logged when the host's tab appears.
  - `sha256.ts`: a synchronous SHA-256.
- **The rules it enforces:**
  - **Bids:** a commit is SHA-256 of `gops-bid|v1|<room>#<game>|round|seat|bid|nonce`. A reveal is accepted only once both commits of its round are in the log. It is then checked for round, then repeat, then both commits present, then the hash, then whether the sender still holds the card, and only then does `applyBidPair` run. A copied commit can't be opened, because the hash binds the seat.
  - **The deal:** the committer (the host in game 0, swapping each rematch) sends a hash of its half. The other player then sends its half, and the committer reveals its own, which must match. The seed is the first 32 bits of SHA-256 of both halves, the host's first. The committer can't reveal before the other half arrives (`out-of-turn`). The rules lock when the seed is committed.
  - **Faults:** `malformed`, `version` (no culprit), `wrong-seat`, `out-of-turn`, `repeated`, `wrong-round`, `early-reveal`, `bad-reveal`, `illegal-card`, `bad-seed`, and `gap` (a transport bug). A fault names the seat and sequence number, is final, and is never applied, so it can stop a match but not change its score.
  - **Two choices worth knowing:** an entry at or below the last applied sequence number is ignored (a reconnect may deliver it again), while a second copy of a message under a new number is a `repeated` fault. A commit, reveal or resignation that crossed a resignation on the wire is ignored rather than faulted, so a race can't turn a finished match into a fault.
- **Why a synchronous SHA-256:** `crypto.subtle.digest` only returns promises. With it, every step of the reducer would be async, and 7.2 would have to queue state updates in React. The hand-written one is 78 lines. It matches the FIPS examples, and `crypto.subtle` on random bytes at every length from 0 to 300.
- **Tests:** 328 unit tests (47 new).
  - `protocol.test.ts` (8): SHA-256, parsing every message, malformed input never throwing, names, what the hashes bind, the seed, secrets.
  - `friend.test.ts` (39, in the node environment):
    - full 13-, 9- (ties discarded) and 7-card (open hand) matches with the host first, the guest first, and a changing first bidder. After every round both views must mirror each other and the shared states must be equal, and the final match must equal the same bids run straight through the engine.
    - the seed exchange, a rematch with the roles swapped and new rules, and a resignation crossed by a commit.
    - every fault from a scripted cheating guest, including a changed reveal, a changed nonce, a copied commit, a held-card and an out-of-deck card, an early reveal with and without its own commit, the wrong round for a commit and for a reveal, a repeated commit, reveal, hello and rematch, a version mismatch, malformed bodies, the wrong seat, the wrong time, and a bad or early seed. A cheating host is caught too. After each fault the test checks that the score is unchanged and the honest side sends nothing more.
    - replays: the same log twice, the log JSON round-tripped, every entry delivered twice, and the result equal to both live sessions; a fault replays to the same fault; a reconnect resends nothing; a reload after sealing a bid reveals it from the saved secrets, and without them the view says `lostSecret`.
    - two tabs over a fake `BroadcastChannel`, with the guest's tab opening first, and again over Node's real one.
  - Lint, the type check and the build pass.
- **Gotchas:**
  - In jsdom, and on Windows generally, each `setTimeout(0)` waits for a timer tick of about 15 ms, which made a 13-card loopback match take over a second. `MemoryRoom.settle()` and the tests now use `nextTask()` (`setImmediate` where it exists), and `friend.test.ts` runs in the node environment. The file now takes 0.2 s.
  - The `BroadcastChannel` log lives in the host's tab. If that tab reloads, the room starts over. That's fine for `?friend=local`; the relay (7.3) keeps the log online.
- **Known limits (by design, for later tasks):**
  - The seed committer learns the deal one message before the other player, and could walk away instead of revealing. 7.5 treats leaving as resigning.
  - Both browsers know the prize order from round 1 (7.7).
- **Not verified:** no e2e or screenshots, because nothing in the UI changed. Python tests weren't run, because no Python changed. The real `BroadcastChannel` was tested in Node, not in a browser (that's 7.2's e2e).

### 6.15 Coach: flat rounds, and how readable you were (2026-12-16)

- **What changed for the player:**
  - **Flat rounds.** Every graded round now says how many of the hand's cards were as good as the best one, under the grade in the round table ("3 of 13 cards fine", "all 8 cards fine"), with a footnote explaining it. A round is flat when at least two thirds of the hand was. A Best in a flat round shows as "Best · flat" in muted type and is left out of the headline tiles; a line under them says how many there were ("4 flat rounds: 4 more bids were Best in rounds where at least two thirds of your hand was as good as the best card…"). A bid that missed in a flat round keeps its grade and its tile: it was one of the few cards that weren't fine.
  - **How readable you were.** Against Sable and Echo (and the variants' Experts) the review ends with a block that says what the rival's model of the player concluded and from which round, for example: "Sable read you as a prize-matcher by round 4. Sable keeps a running guess at how you bid. After your first 3 bids it was at least 90% sure that your bids follow the prize, and it ended the match over 99% sure. Of your 12 bids with a choice of card, all 12 were within one of the prize. From then on Sable bid against that habit, so some of the better bids the coach names were only there because Sable expected yours." The other outcomes are "read your bids as random", "found no habit to use" (balanced play), "recognised your bidding" (Echo's learned habits) and "never settled on a read of you". Pip, Juno and Mara keep no model, so they show no block.
- **Flat rounds, in code** (`game/review.ts`): `RoundReview` gains `options` (cards in hand), `fine` (cards within `GRADE_LIMITS.best` of the best, on the grade's measure: the rival's mix when known, else perfect play) and `flat` (`fine ≥ FLAT_SHARE × options`, `FLAT_SHARE` = 2/3). `isFlatBest(review)` and `choiceCounts(reviews)` (the tiles' counts and the flat Bests apart). `choiceText` in `reviewText.ts`. No grade changed: the calibration's grade columns equal 6.14's.
- **The read, in code:**
  - `OpponentModel.belief()` (`bot/exploit.ts`) sums the posterior by family (`value`, `rank`, `uniform`, `equilibrium`, and `habit` for Echo's extras). `ExpertDecision.belief` is the belief the decision was made on, so after the player's bids in the earlier rounds; `BidMix.belief` carries it out of the Expert's and Echo's `distribution`.
  - The worker's `mixes` answer has `beliefs` when every replayed mix has one. `BotClient.mixes` now returns `{ mixes, beliefs }` (`RivalReplay` in `bot/types.ts`), and the review hook's `Coach.rivalMixes` became `rivalReplay`. The done state has `read`.
  - `game/readability.ts`: `readPlayer(beliefs, match)` gives `{ kind, round, leaning, share, bids, nearPrize }`. A read is at least `READ_SHARE` = 0.9 on one kind at the model's last bid; `round` is the first round from which that held without a break. `bids` counts the rounds with more than one card in hand, `nearPrize` those within one of the prize. `readabilityText` in `reviewText.ts` has the words.
- **Two choices worth knowing:**
  - **The face-value and rank matchers are one kind, "prize-matcher".** A player who bids the prize itself always holds the same cards as the prizes left, so both families predict the same card and the model splits its weight between them. With the families apart, a strict prize-matcher was never "read": the face-value family alone stayed at 0.52–0.86 in three probe games, while the two together were at 0.98 or more from round 4.
  - **90%, held to the end.** At 0.75 the read often landed after a single bid (one bid on the prize took the matchers from 0.60 to 0.69–0.95 in six probe games). At 0.9 it lands in rounds 2–5, which is closer to "read".
- **Calibration** (`training/reports/coach-v3/`, `bench-coach.mjs` with three new columns, 30 seeded games a cell, 16 cells, about 9 minutes):

  | Style against rival | Best | Flat rounds | Bests that were in flat rounds | The rival's read (games of 30, median round) |
  |---|---:|---:|---:|---|
  | match-prize, Sable | 26% | 25% | 87% | prize-matcher 30 (round 3) |
  | match-prize+1, Sable | 40% | 38% | 92% | prize-matcher 30 (round 3) |
  | random, Sable | 42% | 28% | 64% | random 20 (round 5), no read 9, prize-matcher 1 |
  | equilibrium, Sable | 63% | 27% | 42% | balanced 17 (round 7), no read 9, prize-matcher 4 |
  | match-prize, Echo | 28% | 28% | 94% | prize-matcher 30 (round 2) |
  | match-prize, Pip | 57% | 24% | 40% | keeps no model |
  | match-prize, Mara | 25% | 8% | 31% | keeps no model |

  - **Done-when:** the review of a strict prize-matching game against Sable names the habit and the round (30 of 30 games; the unit test checks three sampled games and a fixed one, the e2e the fixed one: "by round 4"). A round where most of the hand is within the Best limit is shown as flat (unit tests on built cases and on a real match; the e2e checks "Best · flat" and "all 8 cards fine" in round 6).
  - Flat rounds are mostly the rounds played well behind or well ahead, where every card is worth about the same. A style that loses every match to Sable gets nearly all its Bests there, which is the false praise this task was for.
  - The flat threshold hardly matters: 36–40% of rounds at one half of the hand, 31–36% at two thirds, 29–32% at three quarters (100 graded bids against Sable).
- **Honesty limits of the read:** it reports the model, and the model can be wrong. It took an equilibrium bidder for a prize-matcher in 4 of 30 games, and a random one once. The count of bids within one of the prize is shown beside it so the player can check. Echo never comes into a match with a read, because its equilibrium hypothesis always keeps the file's 0.3 of the prior; the "from the first bid" wording exists but is reached only in tests.
- **Tests:** 281 unit tests (18 new). `readability.test.ts` (13): the belief by family from the file's priors, after a bid and with an Echo extra; beliefs with the Expert's and Echo's mixes and none with Mara's; the kinds; the read's round, the limit, no read, a read from round 1; the bid count; a strict prize-matcher against Sable (three sampled games and the fixed one, with the full text); a random bidder read as random; Echo with and without its lesson; the words for every outcome. `review.test.ts` (5 new): the fine count and the two-thirds limit, a miss in a flat round, the perfect-play measure and ungraded rounds, the headline counts, and a real match's flat rounds. `botClient.test.ts`: `mixes` returns the beliefs. 96 e2e on chromium and mobile-chromium (4 new): the readable prize-matching match against Sable with its flat rounds, and an axe run over the same page; the Pip review shows the choice line and no read; the resumed Sable review shows the block. Lint and the build pass. Screenshots of the review and the round table against Sable (a prize-matcher and a loose bidder) and Pip at 1366×860 and 390×844; they led to the read's headline getting its own line and the footnote saying "within 0.5% of win chance" instead of "half a point".
- **Not verified:**
  - Python tests weren't re-run (no Python changed).
  - The variants: their Experts return beliefs through the same code, but no variant match was reviewed for its read or calibrated.
  - Whether "flat" and the read's wording are clear to people; I'm the only reader so far. Real phones and Safari.
  - The read after a worker crash mid-match is the replay's, from round 1, which is what a fresh engine would have concluded, not the restarted one that played (the 6.14 note on crashes).

### 6.14 Coach: grade each bid against the rival faced (2026-12-16)

- **What changed for the player:** "Review my bids" now replays the rival's side of the match and grades each bid against the mix the rival was actually playing in that round. The perfect-play grades are still shown, in one line under the tiles and under a table cell where they call the bid an error of another size. There is a sixth grade, **Missed chance**. The list of costly bids says why in terms of the rival, for example: "You bid 5 on the 6 prize. Mara mostly bids 6 here. A 9 takes the pot almost always; your 5 about one time in ten. That left about 25% of your win chance on the table. Against perfect play the bid was sound." (the wording is in `game/reviewText.ts`) The in-game hint is unchanged (equilibrium play).
- **The rival's mix:**
  - `TierEngine` (`bot/engines.ts`) gained `distribution(observation, legalRanks)` (the mix; `choose` is now one draw from it, so play is unchanged), `stateful`, and `fresh()` (an engine for the same file that has seen no match; itself for personas, policies and plain search).
  - `replayMixes(engine, rounds, lesson)` replays a match's rounds from round 1 through a fresh engine. Echo first learns `lesson`, which `App.tsx` keeps from the start of the match (`lessonRef`). The playing engine is not touched, so a new match can start while a review runs.
  - Worker requests `mixes` (the whole match in one request, 45 s limit) and `follow`; `analyze` takes an optional `rivalMix`. `BotClient.mixes`, `BotClient.follow`. `game/review.ts` has `rivalRounds(match, version)`, the rounds as the bot saw them.
- **The loss and the grades** (`bot/analysis.ts`, `game/review.ts`): `analyzePosition(model, position, rivalMix)` adds `rival: { cards, mix, bidValues }`, each bid's expected match score against the mix on the same `searchPayoff` matrix. `RoundReview` now has `versus` ('rival' or 'perfect'), `loss` on that measure, `perfectLoss`, `perfectGrade` and `read` (the rival's likeliest bids, the best reply, and how often it and the bid take or tie the pot). Without a mix (friend matches, Phase 7) `reviewRound` grades against perfect play as before.
- **The retune is a naming rule, not new numbers.** `GRADE_LIMITS` stays 0.5 / 2 / 5 / 12%. `SOUND_LIMIT` = 2%: a bid that gives away less than that against perfect play is sound and is never called an error. Sound bids are Best, Good (under 5% against the rival) or a Missed chance (5% or more). Unsound bids are an Inaccuracy, Mistake or Blunder by what they cost against the rival. The best reply is Best even when perfect play would punish it. I first named sound bids in the 2–5% band Inaccuracy; that called 10–16% of an equilibrium bidder's bids inaccurate, so they became Good.
- **Calibration** (`web/scripts/bench-coach.mjs` and `coach-sim.ts`, 30 seeded games a cell, 5 styles × 5 rivals, about 15 minutes; `training/reports/coach-v2/`). Best / Missed chance / Mistake or Blunder, then the share at Mistake level or worse (a loss of 5% or more, whatever the name), then the same share on the old measure:

  | Style against rival | Score | Best | Missed | Mistake or Blunder | Mistake level+ | Old measure: Best, mistake level+ |
  |---|---:|---:|---:|---:|---:|---|
  | random, Pip | 33% | 26% | 30% | 21% | 51% | 72%, 19% |
  | random, Mara | 3% | 34% | 36% | 14% | 50% | 79%, 11% |
  | match-prize, Mara | 10% | 25% | 46% | 6% | 52% | 89%, 4% |
  | match-prize, Sable | 0% | 26% | 52% | 4% | 55% | 91%, 1% |
  | equilibrium, Mara | 47% | 42% | 44% | 0% | 44% | 100%, 0% |
  | equilibrium, Sable | 47% | 63% | 6% | 0% | 6% | 100%, 0% |
  | best-reply, any of the five | 42–100% | 100% | 0% | 0% | 0% | 95–99%, 0–1% |

  - **Done-when:** random gets 26% Best against Pip and 34% against Mara (target at most 45%); the prize-matcher against Mara has 52% at Mistake level or worse and 0 of 30 all-Best games (target at least 35% and none); the best reply is Best on every bid, 30 of 30 games against each rival.
  - **How I read the 35% check:** by what a bid cost, not by its name. Only 6% of the prize-matcher's bids against Mara are *named* Mistake or Blunder; 46% are Missed chances, because its bids are nearly all sound against perfect play (89% Best there). The plan asked for both things (at least 35%, and sound bids named differently), and they only fit together read this way. The plan's ✅ note says so.
  - In all 25 cells the replayed mixes equal the mixes played exactly (largest difference 0), Sable and Echo included.
- **Side findings:**
  - A player who could see the mix would score 100% / 88% / 97% against Pip / Juno / Mara and 63% against Sable. Against Echo the same style scores 42%: Echo learns from the earlier matches of the run, and a reply that is best for one round isn't the best plan against a rival that learns.
  - The prize-matching styles win none of 30 matches against Sable or Echo.
- **A resumed match now keeps Sable's and Echo's read of the player.** Before, a page reload restarted their opponent model and risk budget at the resume round (and Echo's on any resume), so reloading was a way to make Sable forget. `startGame` now calls `bot.follow(rivalRounds(resume.state, …))`, which replays the earlier rounds through the playing engine (`followRounds`; a no-op for the lower tiers). This also makes the review's replay exact for resumed matches. A late resume against Sable loads about a second longer.
- **Fixed on the way:** in the round table a tied row coloured its last cell orange, which was the Coach column once the review had run (since 6.1). The rule now targets the result cell (`td.outcome`).
- **Tests:** 263 unit tests (20 new). `review.test.ts`: the rival values and a bad mix; the naming rule; a missed chance, a risky Best and an error; the wording, odds and articles; `rivalRounds`; the Expert's replay equal to its play while the engine is mid-match, a cold engine differing and a followed one matching; the lower tiers stateless; Echo with and without its lesson; a 7-card open-hand, ties-discard match against its own Beginner and Expert; and the simulation (a best reply all Best against Pip and Mara, a prize-matcher against Mara over 30% costly). `botClient.test.ts`: `rivalMix`, `mixes` and `follow`. 92 e2e on chromium and mobile-chromium (2 new): the Pip review's tiles, note, perfect-play line and wording; a resumed Expert match reviewed against Sable with no page error; Echo's review at the end of its match. Lint and the build pass. Screenshots of the review and the round table against Pip, Mara and Sable at 1366×860 and 390×844 (they caught "only almost never", the rival's bids listed in an odd order, a perfect-play line under every Good bid, and the tie-row colour).
- **Gotchas:** a background command stops at 10 minutes unless it is given a longer timeout; the first calibration was cut off before it wrote anything, so the script now saves after every cell. `web/scripts/` isn't in `tsconfig.app.json`; `review.test.ts` imports `coach-sim.ts`, which gets it type-checked.
- **Not verified:**
  - Python tests weren't re-run (no Python changed).
  - Review time on a real phone. In desktop Chromium a 13-round review took 0.9 s against Pip or Mara and 1.4 s against Sable; Sable's and Echo's replay is one worker request, and a new match's first bid waits behind it.
  - The variants were not calibrated, only unit-tested. Real phones and Safari.
  - Whether "Missed chance" reads well to people. Against Sable a strict prize-matcher sees mostly missed chances whose best reply only exists because Sable had read the habit (she dumps an Ace when she expects to be outbid). That is true to her mix but can't be learned from one review; 6.15 (how readable you were) is the place to explain it.
  - A worker that crashes mid-match still restarts Sable's read from that round; only resumes follow the earlier rounds.
  - The cost numbers assume best play from the next round on, so against a weak rival they are approximate.

### Coach review and the multiplayer plan (2026-12-16, not a plan task)

- **Why:** the user played a few games and the coach's review called every bid Best.
- **Finding:** the coach is wired correctly, but its measure can hardly say anything else. It grades a bid against a rival playing the equilibrium mix, and against that rival about 75% of the cards in hand are within the Best limit in a typical round (70–80% in every cell below).
- **Probe** (a temporary vitest file, not kept): 30 seeded 13-card games per bidding style, against an equilibrium bot, Pip's persona mix and Mara's policy mix, graded with today's `GRADE_LIMITS`. "Shipped" is today's measure. "Rival's mix" values each bid against the mix the rival actually plays, on the same `searchPayoff` matrix. Each cell is Best / Mistake or Blunder.
  - Random bidder against the equilibrium bot (scores 10%): shipped 76% / 13%, and 4 of 30 games had every bid Best.
  - Random against Pip: shipped 73% / 17%; rival's mix 34% / 45%.
  - Strict prize-matcher against Pip (scores 83%): shipped 90% / 2%; rival's mix 57% / 20%.
  - Random against Mara: shipped 78% / 12%; rival's mix 38% / 47%.
  - Strict prize-matcher against Mara (scores 23%): shipped 87% / 5%, with 8 of 30 games all Best; rival's mix 31% / 48%.
  - Prize + 1 against Mara (scores 53%): shipped 93% / 3%, with 17 of 30 games all Best; rival's mix 58% / 28%.
  - Equilibrium bidding against Mara: shipped 100% Best; rival's mix 43% / 42%. So the limits need retuning for the new measure, and a sound bid that misses a chance needs a different name from an error.
- **Caveats:** 30 games a cell, so the scores are rough. Mara's and Pip's mixes were read straight from `playDistribution` and `personaDistribution`. Sable's exploiting mix, Echo and the variants weren't probed.
- **Tasks added:** 6.14 (grade against the rival faced) and 6.15 (flat rounds, and how readable the player was).
- **Multiplayer:** judged feasible, and Phase 7 (7.1–7.7) was added. The user chose a Cloudflare relay (a Worker with one Durable Object per room) over browser-to-browser WebRTC. Cloudflare's docs listed SQLite-backed Durable Objects on the Workers Free plan with 100,000 requests a day when checked on 2026-12-16; 7.3 checks again before building. The relay's deploy is a step for the user.
- **Models:** the user is now on the Max plan and said saving usage isn't important, so the new tasks all run on `opus` (§5 of the plan). The Control Center tools can't set a task's model, so the user sets it in the dashboard.

### Wrap-up: README, push, and two CPU-dependent float checks (2026-12-16, not a plan task)

- **README** now describes the finished app (five rivals, variants, daily deal, coach, watch mode), links the live site and lists every npm script; the root `package.json` gained `preview`.
- **CI failure on the push of 6.4–6.13:** three training tests passed here but failed on the Linux runner. `test_a_position_gets_the_same_values_however_the_batch_is_split` (passed CI once before) saw 1.5e-8 differences: some CPUs' float32 kernels round by batch shape despite the padding, so it now allows `atol=1e-6`. `test_open_fixture_is_up_to_date` compared LP mixed strategies at `atol=1e-9` and saw 1.4e-6 drift; it now uses 1e-5 (the other variant fixtures use 1e-6). Cards and bids are still compared exactly.

### 6.13 Load variant models on demand (2026-12-16)
- **Change:** `web/vite-plugin-offline.ts`. `SKIP` now matches `models/<folder>/…`, so the precache keeps only the standard 13-card tiers (`models/*.json|gmlp` and `manifest.json`). In the worker, a fetch of a variant file is cache-first, stored on a network success; the fetch of a variant `manifest.json` also fetches every file the manifest lists (`cacheFolder`, kept alive with `event.waitUntil`), so a folder is complete after one visit. The cache name is a hash of the precache, so a new build drops the old runtime copies and they reload on demand.
- **Test:** `e2e/offline.spec.ts` (new): after the first visit no variant file is cached; choosing Quick 9 caches its manifest and four tier files; offline, all five answer 200 and an unvisited folder (`quick7`) doesn't.
- **Checks:** lint, 243 unit tests, build, 90 e2e (chromium and mobile-chromium). Python untouched, so its tests weren't re-run. No UI change, so no screenshots.
- **Not verified:** the saving on a real network (the precache list is now 5 model files instead of 25 folders' worth, by reading `dist/sw.js`); behaviour on a browser other than Chromium.

### 6.12 Calibrate the ties-discard ladders (2026-12-16)
- **Why the top steps were steep:** under discard the old Skilled (noise 0.25, no waste) is almost exactly `match-prize`. The 9-card league had the Expert beating match-prize 0.90 and Skilled 0.88, while `match-prize+1` held it to 0.69 and still beat Casual 0.75. Outbidding a prize matcher by one wins the prize, and a tie costs nothing extra once it's discarded, so a matcher is easy to read. A noisier matcher doesn't help: it gets weaker against Casual faster than it gets harder to read.
- **The lever, a persona bid offset:** `Persona.offset` (Python) / `offset` (TS `personaDistribution`, `PlayHeader.persona`): the persona aims at `prize + carryWeight × carried + offset`. It's optional and written only when not 0, so every other persona file and policy header keeps its bytes (the tier-parity, quick, open and Echo fixtures regenerated byte-identical; open-hand.json changed only in the Expert file names). Validation rejects a non-finite offset on both sides.
- **Settings** (sweeps with 500–1,500 deals per seat against the shipped Casual, Beginner and Expert of each folder, then the full leagues):

  | | Casual | Skilled |
  |---|---|---|
  | 13 cards | PPO at T 1.5 + 0.6 × persona noise 3, waste **0.3 → 0.2** | PPO at T **1.0 → 0.7** + 0.6 × persona noise **0.4 → 0.5**, **offset 1.0** |
  | 9 cards | persona noise **2 → 1.7**, waste 0.1, **offset 0.3** | persona noise **0.25 → 0.4**, **offset 0.45** |
  | 7 cards | persona noise **2 → 1.5**, waste **0.1 → 0.05**, **offset 0.5** | persona noise **0.25 → 0.4**, **offset 0.3** |

  Beginner and the four Experts are unchanged (the Expert files are byte-identical, only renamed). On 13 cards a stronger persona mix makes Skilled *easier* to exploit (persona weight 0.8: Expert 0.87), and weight 0.4 brings the Expert down to 0.67, so the mix stays at 0.6 and the offset does the work. The open-hand discard folders reuse the same lower tiers (a test checks the settings match).
- **Leagues** (3,000 games per seat, 12 agents as in 6.7; reports overwritten in `training/reports/league-discard/`, `league-quick9-discard/`, `league-quick7-discard/` and their `-open` twins; the 6.7 numbers are in git history):

  | Step (head to head) | 13 | 9 | 7 | 13 open | 9 open | 7 open |
  |---|---:|---:|---:|---:|---:|---:|
  | Casual over Beginner | 0.73 → **0.76** | 0.76 → **0.77** | 0.70 → **0.75** | **0.76** | **0.77** | **0.75** |
  | Skilled over Casual | 0.76 → **0.74** | 0.83 → **0.78** | 0.84 → **0.74** | **0.74** | **0.78** | **0.74** |
  | Expert over Skilled | 0.84 → **0.73** | 0.88 → **0.73** | 0.84 → **0.75** | **0.73** (was 0.82) | **0.73** (was 0.87) | **0.73** (was 0.81) |
  | Expert Elo (random = 0) | +714 → +697 | +522 → +500 | +473 → +460 | +701 | +500 | +456 |

  Every step of all six ladders is now 0.73–0.78. The first 9-card Casual (waste 0.05) gave Casual over Beginner 0.794, too close to the edge, so it went back to waste 0.1 and both 9-card leagues were re-run.
- **A side effect worth knowing:** Skilled now plays a little like `match-prize+1`, so on the quick lengths it scores as well as the Expert against `noisy-match` (9 cards: Skilled 0.76, Expert 0.72; 7 cards: 0.75 and 0.76). The Expert still beats Skilled 0.73–0.75 head to head and has the highest Elo in every league. Skilled also loses to `match-prize+1` (0.35 on 9 and 7 cards).
- **Files:** `training/configs/tiers-{discard,quick9-discard,quick7-discard}[-open].json`, with versions bumped to `v2d2`, `q9d2`, `q7d2`, `v2do2`, `q9do2`, `q7do2`. The browser checks model hashes but fetches plain URLs, so a renamed file can't be served from a stale HTTP cache.
- **Fixture:** `contracts/fixtures/ties-discard.json` gained `tiers`: each discard folder's Beginner, Casual and Skilled bid distributions on every round of four seeded discard games (52 / 36 / 28 positions), with `distributionTolerance` 1e-6. `ties.test.ts` loads each shipped file (hash-checked, built with `createEngine` for its deck and rule) and matches Python's distributions, offsets included.
- **Tests:** Python 224 (new: the offset shifts the aim, round-trips and is optional; the discard ladders bid over the prize and the open folders share the lower tiers; the fixture's tiers section is current). Web: lint, 243 unit tests (new: offset in `tiers.test.ts`, the ladder parity test in `ties.test.ts`), build, 88 e2e on chromium and mobile-chromium. No UI changed, so no screenshots.
- **Cost:** the six leagues took about 2 h 10 min in one background job (8 workers; each 13-card league about 50 min, a 9-card one 8 min, a 7-card one 5 min), plus the two 9-card re-runs.
- **Not verified:** how the new Casual and Skilled feel to people (the offset makes Skilled a slight overbidder under discard, which is plausible for a decent human but untested); exploitability of the discard Experts (still no probe off 13-card carry).

### 6.7 Variants, slice 3: open hand (2026-12-16), task done
- **Product:** a "Prizes" picker under the Ties picker: "Hidden order" (turned up one by one; the standard game) or "Open hand" (the whole prize deck dealt face up before round 1, as the user defined it). It works with every length and tie rule and is remembered (`preferredPrizeOrder`). During an open-hand bid the table shows a "Coming up" queue under the prize: the face-up prizes in order, the next one highlighted, with the points still to come ("Last prize" on the final round). The round marker shows an "Open hand" chip (stacked with "Ties discard" on phones, so the help button stays on screen). Echo's card is disabled ("Plays the standard full game only"), and picking open hand while Echo is selected moves to the Expert. The results page, Play again, Rematch, the next tier, a resumed match and challenge links (`&order=open`) keep the order; the start button reads e.g. "Play Sable · 7 cards · open hand · ties discard". The tutorial mentions it.
- **Rules and storage:** `MatchState.prizeOrder` (`PRIZE_ORDERS`; `startMatch(seed, deck, ties, order)`). A state without it is hidden. The deal itself is unchanged (the same seed gives the same prize order either way), so only what the bots and the table see changes. Optional new fields, so the schema stays v1: `MatchSummary.prizeOrder` and `StoredMatch.prizeOrder` (written only for open) and `PlayerData.preferredPrizeOrder`. `isFullGame` now also needs a hidden order, so open-hand games stay out of the rating, achievements, tier stats and Echo; the record's note now says "13 cards, ties carried, prizes hidden".
- **Observation v3 (72 features):** v2 plus 12 order slots: slot i is the prize turned up i+1 rounds after the current one, divided by the deck size, 0 past the end. Only open-hand models read it; encoding v3 for a hidden-order state throws. `LATEST_OBSERVATION_VERSION` is now 3 in TS and Python, and the manifests mark each open Expert `observationVersion: 3`; every hidden-order model keeps its version (the default encoding is unchanged). v3 is chosen per model (`observation_version: 3` with `order: open`, enforced together in the value-iteration config). The observation fixture gained v3 rows; every other fixture regenerated byte-identical.
- **Why separate nets, and what knowing the order is worth** (exact, open-order best response; `best_response(..., order="open")` makes every permutation a root):

  | Deck, ties | Hidden equilibrium, exploitability in open games | Open equilibrium | Open eq. vs hidden eq. |
  |---|---:|---:|---:|
  | 4, carry | 0.153 | 0 | 0.517 |
  | 4, discard | 0.020 | 0 | 0.505 |
  | 5, carry | 0.256 | 0 | 0.527 |
  | 5, discard | 0.065 | 0 | 0.512 |

  A 5-card open net (256×3, 2,000 games per iteration) reaches exploitability 0.042 at iteration 30 (the standard 5-card net: 0.076).
- **Search and endgame:** the depth-1 search's children in an open game use the known next prize (no average over reveals), and the child observations carry the rest of the order. Open models have no round-1 opening tables (round 1 is searched live). The endgame is a new known-order exact solver, `OrderedSolver` (Python) / `OrderedEndgameSolver` (`bot/endgame.ts`), with the same relabelling as the hidden one. Search over exact open values is unexploitable (4.7e-9 on 5 cards). The Expert's exploitation and risk budget are unchanged.
- **Nets** (six runs, `training/configs/value-deck{7,9,13}[-discard]-open.yaml`, 256×3; scores vs random / match-prize / noisy-match): 7 carry i60 0.769 / 0.594 / 0.574; 7 discard i60 0.760 / 0.542 / 0.596; 9 carry i40 0.803 / 0.604 / 0.569; 9 discard i40 0.790 / 0.529 / 0.576; 13 carry i40 0.836 / 0.546 / 0.530; 13 discard i40 0.817 / 0.513 / 0.532. The 13-card runs stopped at their 1.8 h limit; the 9-card ones were stopped at 41–42 of 70 (checkpoint 40, flat since 20–30). Hashes in `training/releases/README.md`.
- **Tiers:** `training/configs/tiers-open.json`, `tiers-discard-open.json`, `tiers-quick9-open.json`, `tiers-quick9-discard-open.json`, `tiers-quick7-open.json`, `tiers-quick7-discard-open.json` (versions v2o, v2do, q9o, q9do, q7o, q7do) in `web/public/models/<same name>/`. The lower tiers are the hidden-order ones, unchanged (personas and PPO policies don't read the order); the Expert is the open net with the same settings as its hidden counterpart. Headers and manifests carry `"prizeOrder": "open"`. In the browser `createEngine` refuses a model for the other order and `modelsFolder(deck, ties, order)` picks the folder.
- **Leagues** (3,000 games per seat, 12 agents with the hidden-order Expert of the same rule added as `hidden-expert`; `training/reports/league-open/`, `league-discard-open/`, `league-quick9-open/`, `league-quick9-discard-open/`, `league-quick7-open/`, `league-quick7-discard-open/`):

  | Step (head to head) | 13 | 9 | 7 | 13 discard | 9 discard | 7 discard |
  |---|---:|---:|---:|---:|---:|---:|
  | Casual over Beginner | 0.76 | 0.77 | 0.72 | 0.73 | 0.76 | 0.70 |
  | Skilled over Casual | 0.75 | 0.72 | 0.72 | 0.76 | **0.83** | **0.84** |
  | Expert over Skilled | 0.73 | 0.75 | 0.72 | **0.82** | **0.87** | **0.81** |
  | Open Expert vs hidden-order Expert | 0.51 | 0.52 | 0.52 | 0.48 | 0.51 | 0.51 |
  | Expert Elo (random = 0) | +663 | +467 | +426 | +716 | +522 | +468 |

  The carry ladders are all 0.72–0.77. The discard ones inherit the hidden discard ladders' steep top steps (the same personas), so 6.12 now covers them too. Against the hidden-order Expert the open Expert scores only 0.48–0.52 (13 cards under discard: +716 against +715 Elo, a tie within the intervals). Both play close to equilibrium, where knowing the order is worth little head to head; the gain shows against weaker play (e.g. 7 cards: 0.75 against match-prize+1, where the hidden Expert scores 0.66). The hidden equilibrium is exploitable in open games, but neither Expert is built to find that.
- **Fixture:** `contracts/fixtures/open-hand.json` (`open_fixture`): a 13-card carry and a 7-card discard match with fixed bids (v3 observations round by round), known-order exact endgames (strategy, value and payoff), and each open Expert's games (all six folders) against match-prize, noisy-match and random, replayed round by round in TS.
- **Tests:** Python 220 (new `test_open.py`, 18: v3 contents, vector/reference parity on 13 and 7, an explicit order, order/config validation, open vs hidden equilibria on 4 cards under both rules, `OrderedSolver`, search over exact open values, a hidden league refusing open agents, the fixture is current, every shipped open folder matches its manifest, export refusing a hidden checkpoint). Web: lint, 242 unit tests (new `open.test.ts`, 16; run twice), build, 88 e2e on chromium and mobile-chromium (new `open.spec.ts`: a whole 7-card open Expert match staying out of the main record, with the queue shrinking each round; a resumed 9-card open match showing the rest of the order; a 13-card open + discard challenge link and a hint). Screenshots of the pickers and the 7- and 13-card open tables at 1366×860 and 390×844 (they caught the combined rule chip pushing the phone's help button off screen).
- **Gotchas:** two leagues with `--workers` running at once crashed one with a torch shared-memory error ("Couldn't open shared event … error code 6"); run them one at a time (a working note). The 13-card Expert replay in `tiers.test.ts` (2.1 s alone, the same at the previous commit) went past vitest's 5 s default once `open.test.ts` joined the parallel suite, and the endgame search test did while a league ran, so both now have the 60 s timeout the other replay tests use. Background commands stop at 2 hours, so long runs go one per job. The offline precache now holds every variant folder: open hand adds about 4.2 MB (`web/public/models` is 8.5 MB), so a first visit downloads twice what it did; follow-up 6.13.
- **Not verified:** exploitability of the open Experts (no probe; `release` and its probe are still 13-card, carry, hidden order only); real phones and Safari.

### 6.7 Variants, slice 2: ties discard (2026-12-15)
- **Product:** a "Ties" picker under the length picker: "Ties carry" (a tied prize joins the next; the standard rule) or "Ties discard" (a tied prize is lost). It works with every length and is saved (`preferredTieRule`). Echo's card is disabled under discard ("Plays full games with ties carried only"), and picking discard while Echo is selected moves the selection to the Expert. The table shows a "Ties discard" chip in the round marker (under the round number on phones), discarded prizes as dashed, struck-through slots in the prize strip ("Discarded" legend), "Tie · N discarded" in the ledger and recap, "Tied at X — N pts are discarded" on the reveal, and points in play, the clinch and "Finish now" all leave discarded points out. The results page says "· ties discard" and "Ties discarded N points."; Play again, Rematch, the next tier and challenge links (`&ties=discard`) keep the rule, and so does a resumed match. The start button reads e.g. "Play Sable · 7 cards · ties discard". The tutorial mentions the option.
- **Rules and storage:** `MatchState.tieRule` (`TIE_RULES`, `startMatch(seed, deck, tieRule)`); a state without it carries. Python: `GOPSEnvironment(deck, ties)`, `VectorGOPSEnvironment(deck, ties)` (and `BatchState.ties`), `ExactSolver`/`best_response`/`score_against(..., ties)`, the search's payoff matrices, the league (`--ties`), value iteration (`ties:` in the config) and `export-tiers` (config `ties`). Optional new fields, so the schema stays v1: `MatchSummary.tieRule` and `StoredMatch.tieRule` (written only for discard; the summary's existing `ties` field is a count, hence the name) and `PlayerData.preferredTieRule`. Unknown rules drop the record. `isFullGame` now means 13 cards **and** ties carried, so discard games stay out of the rating, achievements, tier stats and Echo; the record's note says "Quick and ties-discard games…".
- **Observation:** no version bump. v2 feature 57 (points in play) is now computed as carried + current prize + unrevealed prizes in both languages, which is the same number under carry and the right one under discard. Every existing fixture regenerated byte-identical. In TS, `discardedPoints(history)` finds discards from the history alone (a tie with `carriedAfter` 0).
- **Why per-rule nets:** I expected the carry nets to score discard positions as they are (slice 1's note said so). A 5-card check says no, because the net's values assume a tie carries:

  | 5 cards, played under discard | Exploitability | vs exact solver |
  |---|---:|---:|
  | Standard (carry-trained) net + search | 0.475 | 0.432 |
  | Discard-trained net + search | 0.096 | 0.492 |

  (Under carry it's the reverse: 0.076 and 0.651.) So each length got a discard value net: `value-deck7-discard.yaml` (60 iterations), `value-deck9-discard.yaml` (70) and `value-deck13-discard.yaml` (stopped at iteration 41 of 60; checkpoint 40 was already flat). Scores against random / match-prize / noisy-match: 7 cards 0.759 / 0.551 / 0.612, 9 cards 0.792 / 0.530 / 0.576, 13 cards 0.827 / 0.521 / 0.544. Copied to `training/releases/value-deck{7,9,13}-discard-i{60,70,40}.pt` (hashes in its README).
- **Tiers** (`training/configs/tiers-discard.json`, `tiers-quick9-discard.json`, `tiers-quick7-discard.json`; versions v2d, q9d, q7d): the same personas and Expert settings as the carry ladders, on the discard nets. The search header gets `"ties": "discard"` (only when not carry, so every standard file is byte-unchanged) and the manifest gets `"ties"`. The 13-card folder's Casual and Skilled `.gmlp` files are copies of the standard ones (PPO policies, no rule inside), about 200 KB more offline. `export-tiers` refuses a checkpoint trained under the other rule, and the league refuses a release folder whose manifest doesn't match `--ties`/`--deck-size`. In the browser, `createEngine` refuses a file for the other rule ("This model plays ties X, not Y."), `modelsFolder(deck, rule)` picks `models/discard/`, `quick9-discard/` or `quick7-discard/`, and the worker's `init` carries the rule.
- **Leagues under discard** (3,000 games per seat, 12 agents with the standard Expert added; `training/reports/league-discard/`, `league-quick9-discard/`, `league-quick7-discard/`):

  | Gap (head to head) | 13 cards | 9 cards | 7 cards |
  |---|---:|---:|---:|
  | Casual over Beginner | 0.73 | 0.76 | 0.70 |
  | Skilled over Casual | 0.76 | **0.83** | **0.84** |
  | Expert over Skilled | **0.84** | **0.88** | **0.84** |
  | Discard Expert vs standard Expert | 0.52 | 0.54 | 0.55 |
  | Expert Elo (random = 0) | +714 | +522 | +473 |

  The ladders hold, but the top steps are steeper than the carry ladders' 0.70–0.80. Discarding makes mistakes costlier and the game more decisive, and Skilled is already the persona's sharpest setting (noise 0.25). Calibration is follow-up **6.12** (perhaps a bid-offset persona parameter). On 13 cards the standard Expert is close (+707) because ties are rare in strong play, and the discard Expert's edge is only 0.52.
- **Fixture:** `contracts/fixtures/ties-discard.json` (`write-fixtures`, `ties_fixture`): a 13-card and a 7-card seeded match with fixed bids and several ties, round by round (pot, winner, awarded, carried after, scores, the bot's v1/v2 observations); exact discard endgames (win-loss and margin, strategy, value and payoff); and each discard Expert's games (13, 9, 7) against match-prize, noisy-match and random.
- **Tests:** Python 202 (new `test_ties.py`, 17: the discard environment, bad rules, vector/reference parity under discard on 5 and 13 cards (v1 and v2), points in play unchanged under carry, the discard equilibrium unexploitable and the carry one exploitable under discard (and the reverse), a payoff example, search over exact discard values, the endgame and search children carrying nothing under discard, a discard league, the fixture is current, every shipped discard folder matches its manifest and rule (opening matrices equal the discard ones and differ from carry), export refusing a carry checkpoint). Web: lint, 222 unit tests (new `ties.test.ts`, 16), build, 82 e2e on chromium and mobile-chromium (new `ties.spec.ts`: a whole 7-card Expert discard match staying out of the main record, a resumed discard match with "6 discarded", a discard challenge link). Screenshots of the pickers, the table, the reveal, the ledger and the record at 1366×860 and 390×844. They caught the rule chip pushing the phone's help button off screen (now under the round number at 0.7 rem).
- **Gotchas:** background commands stop at 2 hours, so the 13-card run (about 3 min per iteration with the CPU shared) was stopped at 41 and checkpoint 40 shipped. Leagues need `--ties discard --deck-size N --release web/public/models/<folder>`. An older build would count discard games as standard ones (it ignores `tieRule`), so don't roll back across this commit.
- **Not verified:** exploitability of the discard Experts (no probe; the `release` command with its gates and probe is still 13-card carry only); real phones and Safari.
- **Remaining for 6.7:** open-hand mode. The user defined it (through Control Center) as a **known prize order: the whole prize deck is dealt face up before round 1**. The observation has no prize-order features, so this needs either a new observation version with the order, or a search that plans over the known order (the endgame solver can, the value net assumes a random order). Then 6.12.

### 6.11 Probe Echo's exploitability (2026-12-16)
- **Result: no retune needed.** Teaching Echo a habit and then punishing it gains a strong adversary at most 0.014 over the same attack on the Expert, so δ₀ stays 0.1. Report: `training/reports/echo-probe/README.md`.

  | | Probe vs the taught Echo (frozen) | Run, punishing matches vs Echo | The same punisher vs the Expert |
  |---|---|---|---|
  | Taught by `hoarder` | 0.479 (0.464–0.495) | 0.436 (0.406–0.467) | 0.422 (0.392–0.453) |
  | Taught by `match-prize` | 0.479 (0.465–0.496) | 0.410 (0.380–0.441) | 0.484 (0.453–0.514) |
  | The Expert's own probe (2.7) | 0.4725 (0.458–0.489) | | |

  Counting the teaching matches, the adversary does *worse* against Echo than against the Expert (0.232 vs 0.251, and 0.205 vs 0.244): Echo takes more from the habit while it is taught than the punisher wins back.
- **Python twin, `training/gops_rl/adaptive.py`:** `match_bids` / `player_bids` (`habits.ts`'s `playerBids` from a prize order and bid pairs: latest 50 matches, 0.95 decay, no forced last card or post-clinch rounds), `HabitHypothesis` (the kernel habits; `fork` shares the history with per-game match points), `PlayerProfile` (priors and evidence), `AdaptiveOpponentModel` (the file's hypotheses plus the habits, a learned prior per game) and `AdaptiveSearchAgent` (`learn` for a shared history, `learn_each` for one per game; with no bids it is exactly the Expert). `OpponentModel.predict` takes an optional `unrevealed` (ignored by the Expert) and `load_tier` an `expert_class`.
- **Parity:** `contracts/fixtures/adaptive-parity.json` (`write-fixtures`): four saved matches (seed and bids), the profile learned from them, and three whole games of Echo after it, round by round. The web test (`adaptive.test.ts`) rebuilds the profile through `playerBids` and replays the games with `ExpertEngine.adapt`. Strategies match to 1.7e-7 and budgets to 2.4e-7; the fixture's tolerances are 1e-3 and 1e-4, as for the tiers.
- **Probe plumbing:** agent spec `echo:<history.json>` (Echo frozen after the history: it learns within a match, not across); `probe --save-learners` keeps each learner's best snapshot as `learner-<n>.pt`, loadable as `ckpt:<file>@0` (greedy, as the probe plays). New CLI `echo-teach` (a habit teaches Echo for N matches and writes the history) and `echo-runs` (runs of teach-then-punish against Echo and against the Expert on the same deals, in worker processes), in `training/gops_rl/echo_probe.py`.
- **Side finding, a stale model:** after 10 hoarder matches, plain `noisy-match` wins the first two matches against Echo more often than against the Expert (0.330 vs 0.185, then 0.385 vs 0.250), and is about level from the third on (0.264 vs 0.238 over 10). It's a cost against a player who changes style, not exploitability: noisy-match gives away value, so the budget lets Echo exploit with the old model. The plan 6.5 bench saw the same direction with the equilibrium player (+0.047).
- **Cost:** each probe took 73–75 minutes with 4 workers (the Echo habits add little to the search's time); each 100-run job 2–4 minutes. Free memory was about 5.6 GB, so the probes ran one after the other.
- **Tests:** `training/tests/test_adaptive.py` (10: bid extraction with clinches and ties, weights and the 50-match window, habits and forks, the profile's shares and floor, the fixture is current, Echo with nothing learned equals the Expert game for game, in-match learning forgotten at the next match, teaching pays, history files as specs, the runs report) and a `test_probe.py` case for saved learners. Python 185, web lint, 206 unit tests and the build pass. Playwright wasn't run: no app source changed, only a unit test.
- **Gotchas:** the web unit tests that replay Expert games time out at 5 s when a probe holds every core; they pass on a free CPU. A background command is stopped at 2 hours, so run one probe per command. `.pt` files are git-ignored outside `training/releases/`, so the learners aren't committed; the README has the commands to rebuild them.
- **Not verified:** other seeds; habits other than the two; an adversary that retrains during the punishing matches as Echo's model drifts (the frozen probe holds the taught model still, which is that adversary's best case). The probe is a lower bound.

### 6.10 Achievement unlocks on the results page (2026-12-15)
- **What it does:** when a finished match earns badges, the results card shows a box under the score, "Achievement unlocked" (or "3 achievements unlocked"), listing each badge with what it takes. Nothing shows when the match earned nothing. The rows rise in gently unless reduced motion is on. A Daily Deal's streak badge counts too, since the daily result is saved right after the match.
- **The backfill problem from 6.9:** the first save after the update stores every badge the old record already earned, so a plain before/after diff of the stored unlocks would credit them all to this match. `justUnlocked` (`game/achievements.ts`) keeps an unlock only if it is new in the save **and** the record before the save didn't already earn it. `achievementsEarnedSince(before, after)` (`game/storage.ts`) builds both inputs the way `withAchievements` does (full games only), so quick games earn nothing here either.
- **App:** `recordFinished()` replaces the two record calls in `playSelectedBid` and `finishNow`. It loads the data before saving, saves the match and any daily result, and keeps `{ match, unlocks }`. The results card shows the unlocks only while `match` is that same final state, so a rematch or a new game never shows stale ones. Forfeits never reach the results page, so they show nothing (their unlocks still appear in the record).
- **Tests:** four `achievements.test.ts` cases (titles and date, backfill left out, stored unlock whose match has left the history, nothing new) and two `storage.test.ts` cases (a pre-6.9 save where only Beat Pip is new; a seventh Daily Deal in a row earning Daily habit across the match and daily saves). In e2e, the results-page flow checks First win and Beat Pip on a fresh record, a new flow checks that a pre-6.9 save with a win over Pip shows neither, and the post-game axe test now checks the box is there. Lint, 204 unit tests, build, 76 e2e (chromium and mobile-chromium) and the training tests pass. Screenshots checked at 1366×860 and 390×844 (seed 42 finished early: First win, Beat Pip, Clean sheet); on the phone, "Try Casual" is still above the fold.
- **Not verified:** real phones and Safari.

### 6.7 Variants, slice 1: quick games (2026-12-15)
- **The user chose** (through Control Center) to build the quick game first, with "ties discard" and open-hand as later slices. Quick games are left out of the rating, achievements, tier stats and Echo, which are all calibrated on 13 cards. That was my recommendation in the question; the user's answer picked the slice and didn't object.
- **Product:** a "Game length" choice under the rival picker: Full game (13), Quick (9 cards, 45 points) and Sprint (7 cards, 28 points). The choice is saved (`preferredDeckSize`). Echo's card is disabled on a quick length ("Plays full 13-card games only"), and choosing a quick length while Echo is selected moves the selection to the Expert. The table, ledger, round marker, bot hand, prize strip, points in play, clinch, "Finish now", the coach's hint and post-game review, the results page, "Play again", "Rematch same deal", "Try <next tier>" (it stops at the Expert in quick games) and challenge links (`&cards=9`) all follow the deal's length. A resumed match keeps its length. Daily Deal, Watch mode and Echo stay 13 cards.
- **Rules and storage:** `MatchState.deckSize`; `startMatch(seed, deckSize = 13)` deals the low `deckSize` cards with the same shuffle (Python's `shuffled_prizes(seed, deck_size)` matches). `totalPoints`, `deckRanks`, `DECK_SIZES`. `pointsInPlay`, `matchOutlook` and `prizeStatuses` take the deck. On 7 cards the total (28) is even, so a lead equal to the points left stays "open" (a draw is still possible). Optional new fields, so the schema stays v1: `MatchSummary.deckSize` and `StoredMatch.deckSize` (only for quick games), and `PlayerData.preferredDeckSize`. Summaries with an unknown deck size are dropped; `fullGames()` / `isFullGame()` filter for the record, the rating, achievements (stored *and* displayed) and Echo's lessons. The home record counts all matches in its heading and adds a "Quick games: W, L, D" line.
- **Observation:** no version bump. Python's `observe` already scales by the deal's own total and length (`maximum_score`, `deck_size − 1`), so the TS encoder now does the same (bit-identical on 13 cards, where every existing fixture is unchanged). Models are per size instead.
- **Bots:** the search, endgame solver and Expert take the deck size from the model header (`search.deckSize`). `positionFromObservation(obs, deckSize)`, `EndgameSolver(reward, tiebreak, deckSize)`, `shapeReward(margin, reward, maximumScore)`. Each engine has a `deckSize`, set when the worker builds it from the manifest's `deckSize` (`init` carries it), and a search file refuses another length. Persona files play any deck. `loadManifest` caches one promise per URL, and `modelsFolder(deck)` gives `models/`, `models/quick9/` or `models/quick7/`. The service worker walks `dist/`, so both folders are precached; the offline copy grows by about 1.3 MB.
- **Training:** `value-deck7.yaml` (60 iterations × 1,500 games, 256×3, about 20 min) and `value-deck9.yaml` (90 × 2,000, about 65 min, sharing the CPU). Both match the equilibrium numbers: 7 cards 0.77 vs random and 0.59 vs match-prize (the exact 7-card equilibrium gives 0.76 and 0.58); 9 cards 0.80 and 0.575, flat from iteration 40 on. Copied to `training/releases/value-deck{7,9}-i{60,90}.pt` (hashes in its README).
- **Tiers** (`training/configs/tiers-quick{9,7}.json`, `export-tiers` now reads `deckSize` and `version` from the config, refuses policy tiers off 13 cards and checkpoints trained on another deck, and writes `deckSize` into the manifest):
  - Beginner persona noise 4, waste 0.6 of the top 3; Casual noise 2, waste 0.1 of the top 2; Skilled noise 0.25, no waste. Picked from scratch sweeps (2,000–3,000 deals per seat): the 13-card PPO tiers don't exist for small decks, and persona-only ladders have little room on 7 cards. A noisier Skilled narrows *both* the Casual gap and the Expert's edge, because noise makes it harder to read.
  - Expert: the 2.6 Expert on the per-size net. 9 cards: endgame 5, δ₀ = 0.1 as on 13 cards. 7 cards: endgame 6 (exact from round 2) and **δ₀ = 0.3**. At δ₀ 0.1 it beat Skilled only 0.62 (a 7-card match is too short for the budget to grow). Sweep vs Skilled at 1,000–2,000 deals: δ₀ 0.2 → 0.67, 0.3 → 0.69, no budget → 0.81 (but no bound). Exploitation 0.5 without a budget (the 13-card probe-safe setting) gave 0.66. δ₀ 0.3 bounds a flawless exploiter at about 0.65 score (0.55 on 13 cards); none of the settings lost to plain search (0.49–0.51).
- **Leagues** (3,000 games per seat, 7 heuristics; `training/reports/league-quick9/`, `league-quick7/`):

  | Gap (head to head) | 9 cards | 7 cards |
  |---|---:|---:|
  | Casual over Beginner | 0.77 | 0.72 |
  | Skilled over Casual | 0.72 | 0.72 |
  | Expert over Skilled | 0.75 | **0.68** |
  | vs noisy-match, Beginner → Expert | 0.17 / 0.39 / 0.61 / 0.66 | 0.21 / 0.41 / 0.63 / 0.70 |
  | Expert vs match-prize / random | 0.87 / 0.87 | 0.86 / 0.85 |

  The 7-card Expert misses 0.70 over Skilled by about 0.02; I kept the bound rather than drop it. Each tier still beats the one below and the noisy-match score rises at every step.
- **Fixture:** `contracts/fixtures/quick-games.json` (`write-fixtures`, `quick_fixture`): a seeded 9-card and 7-card match with fixed bids (three ties each), with the prize order, the bot's v1/v2 observations every round and the result, plus each quick Expert's games against match-prize, noisy-match and random, replayed round by round. TS reproduces the observations exactly and the Expert's strategies and budgets within the tier tolerances. `expert_games()` was factored out of `tier_fixture` (its output is unchanged).
- **Tests:** Python 174 (new `test_quick.py`: 7-card scoring, the fixture is current, both shipped quick folders match their manifests and deck, export refuses policies and wrong-deck checkpoints). Web: lint, 198 unit tests (new `quick.test.ts`, 14: fixture rules and observations, bad decks, points and clinches, the review replay, both manifests and every engine playing whole quick matches, 13-card files refusing quick deals, Expert replay, wrong-length positions, links, storage, preference, resume). Build. 74 e2e (new `quick.spec.ts`: a whole 9-card Expert match with the record afterwards, a 7-card resume, a quick challenge link, a quick win earning no achievement; plus an axe run with Sprint chosen and at a 7-card table). Screenshots of the picker, the 7-card table, its results and the record at 1366×860 and 390×844. They caught two bugs before commit: the home page's achievement list counted quick wins (the saved unlocks didn't), and the phone length labels wrapped. The keyboard hint now names the deck's top card.
- **Gotchas:** `.gitattributes` only kept `web/public/models/*.json` byte-exact; quick folders need `web/public/models/**/*.json -text` too (added). `league` defaults `--release` to the 13-card folder, so pass `--release web/public/models/quick9` with `--deck-size 9`. The `release` command (gates and probe) is still 13-card only; the quick tiers were exported and leagued directly.
- **Not verified:** exploitability of the quick Experts (no probe was run; the 7-card δ₀ = 0.3 bound is theoretical, in the value net's terms, which are exact from round 2 on 7 cards); real phones and Safari; whether the persona gaps feel right to people.
- **Remaining for 6.7:**
  - "Ties discard": a rules flag in the engine, `GOPSEnvironment`/`VectorGOPSEnvironment` and `ExactSolver`/`EndgameSolver`, with a fixture. The existing nets can score positions as they are (the carried pot is always 0), so it needs no retraining; check with a league.
  - Open-hand mode: in GOPS the hands are already public, so this most likely means the prize order is shown face up in advance. The search and endgame solver need a known-order mode, and the value net assumes a random order. Ask the user what they mean before building it.

### 6.5 Adaptive opponent: Echo (2026-12-15)
- **What it is:** a fifth rival, **Echo** ("Adaptive", 05, crest: a dot with two echo arcs), shown as a full-width card under the four-tier ladder, marked "Off the ladder", with "Has studied N of your bids from M matches". It plays the Expert's file (`expert-v2.gmlp`) with its own engine, `AdaptiveEngine`, and its matches are recorded as `difficulty: 'adaptive'`, model version `<expert version>-adaptive`. Beating Sable now offers "Try Echo". Echo is left out of the rating (it has no fixed Elo), of Watch mode and of "Beat every rival". It gets a row in "By rival" once played. No new model file and no manifest change: `modelFor` in `catalogue.ts` maps Echo to the Expert's entry.
- **What it learns (`bot/adaptive.ts`, `PlayerProfile`):** from the player's bids in the latest 50 saved matches (each match back weighs 0.95× less; forced last cards and rounds after a clinch left out):
  1. the Expert's own hypotheses (81 face-value matchers, 9 rank matchers, uniform) are scored by weighted log-likelihood, and the posterior becomes the next match's prior. The equilibrium hypothesis can't be scored without the search matrix of every past round, so it keeps exactly the file's share (0.3) and the match decides it as before;
  2. four kernel "habit" hypotheses (face: bid minus prize by prize; rank: place in hand by the prize's place among prizes left; one sharp and one broad of each, all also by carried pot), scored prequentially (each bid by the estimate from earlier bids only), so a habit earns weight only by predicting unseen bids. They also learn from the bids of the match in progress and forget those at the next match.
  The learned prior keeps `FLOOR` = 10% of the file's prior, so a player who changes style is picked up within a match. The per-match risk budget (`safety` 0.1) is the Expert's, unchanged.
- **Plumbing:** `ExpertEngine.adapt(adaptation)` and `OpponentModel` take extra hypotheses and priors; with none, the Expert is unchanged (the tier-parity fixture still passes). Worker: `init`/`choose` take `variant: 'adaptive'` (engine kept under `<url>#adaptive`), and a new `learn` request carries the bids. `BotClient.learn` remembers the lesson and repeats it if the worker is replaced. `App.startGame` teaches Echo from `loadPlayerData()` after any forfeit is recorded, so a forfeited match counts.
- **Storage:** `MatchSummary` gains optional `seed` and `bids` (pairs of player, bot), written for every match from now on; malformed ones are dropped on load without losing the result. Schema stays v1. `Difficulty` gains `'adaptive'` (`LadderTier` is the old four). An older build would drop Echo matches from the record, as it doesn't know the tier.
- **Your habits card (`components/HabitsCard.tsx`, `game/habits.ts`):** under the record, from the same bids: a chart of the average bid and the lowest-to-highest range per prize against a dashed bid = prize line, with a native tooltip per prize and a "Show as a table" view; the share of bids within one card of the prize, the average offset, how often a low prize gets one of the three lowest cards. It needs 20 bids, so older matches without bids don't count.
- **Does it learn?** `web/scripts/bench-adaptive.mjs` (Node, no browser; it bundles `scripts/adaptive-sim.ts` with esbuild) plays simulated habitual players for 8 runs × 16 matches against Sable and Echo on the same deals. Report: `training/reports/adaptive-v1/`. Mean margin per match, Sable → Echo: noisy-match +16.2 → +19.8, aggressor +19.5 → +35.5, hoarder +18.4 → +30.3, sloppy (Pip's persona) +19.9 → +26.4, quirky +24.1 → +27.6. Against strong play Echo is no worse. Against a search-equilibrium player it scores 0.441 to Sable's 0.395 (margins −2.3 and −4.9). A player who hoards for 8 matches and then plays the equilibrium scores 0.430 against Echo and 0.383 against Sable after the switch, so a stale model costs nothing measurable. Both bots scoring under 0.5 against the equilibrium player contrasts with 2.6's 0.509 for the Expert against search over 4,000 Python games. At 128 matches that's about 2.5 standard errors, and Sable is unchanged, so it may be noise; the README notes it. The gain shows from about match 3, and is largest against habits outside the Expert's family. Scores move less, because Sable already beats these players 0.79–0.90 of the time.
- **Tests:** `adaptive.test.ts` (habits from nothing and from a habit; carrying a rank habit to other hands; reset; priors keep the equilibrium share and the floor and sum to 1; a hoarder lands on the habits, an exact matcher on the matching hypothesis; Echo with no history plays exactly as the Expert; after studying a hoarder Echo gets more out of round 1; in-match learning is forgotten at the next match), `habits.test.ts` (replay, forced and decided rounds, weights and order, bad records, the 50-match window, tendencies), a client test (variant, lesson, relearning after a crash), a storage test (seed and bids saved, malformed ones dropped), `e2e/adaptive.spec.ts` (seeded history, the Echo card and the habits card, a full match with `data-bot-engine="adaptive"`, the record afterwards) and an axe run with Echo selected and the habits table open. Lint, 184 unit tests, build, 64 e2e (chromium and mobile-chromium) and 169 Python tests pass; Python code untouched. Screenshots of the picker, the Echo card and the habits card at 1366×860 and 390×844 checked; they moved the chart's "bid = prize" label (it hit the data) and the axis names into the caption, and kept the phone copy from wrapping narrowly beside the crest.
- **Not verified:** exploitability. No probe has tried to teach Echo a habit and then punish it (follow-up **6.11**, which needs a Python twin). The per-match budget bounds what a perfect opponent can take in one match to about the Expert's, but that is an argument, not a measurement. Also not verified: real phones and Safari, and how learning feels to real players (the simulated habits are mine). The `learn` step is O(bids²) kernel work: 523 bids from 50 matches took 0.25 s in Node (with the CPU busy), so a slow phone may wait about a second longer before a match against Echo starts. Not timed on a phone.

### 6.6 Watch mode (2026-12-15)
- **What it does:** a "Watch mode" section on the home screen (between the rival picker and the record) lets you pick a left and a right player from the four tiers (default Sable v Mara). "Watch this match" opens a screen where the two bots play a whole match on a fresh deal. Each round shows both bids and the prize, a commentary box (a headline plus up to two notes) and a preview of the next prize; the round-by-round log underneath keeps every round's commentary, newest first. Controls: Pause / Play on, Next round (steps by hand), Slow / Normal / Fast (7 s / 4.2 s / 1.5 s between rounds), New deal. At the end: the winner, a score chart with both names, Watch another deal, Back to home. Two players of one tier show as "Sable (left)" and "Sable (right)".
- **How the bots take their seats:** the left player is the engine's `human` seat and the right player the `bot` seat, so the rules, match state and chart code are reused. `swapSides(state)` gives the left player the bot's view for `encodeBotObservation`. Each seat has its own `BotClient` (its own worker), because the Expert follows one match at a time and two Experts in one worker would share state per model file. Models are verified by hash as usual and are mostly in the HTTP cache already.
- **Commentary (`game/watch.ts`, `commentRound`):** rule-based, from the state before the round and its result. Headline: who won how many points with which card (or the tie and the carried pot). Notes, in priority order, at most two: clinched the match; a swing in the lead (a first lead from level scores isn't one); a big card spent on a pot of 6 or less (winner beat the other card by 4+ ranks); a pot of 9+ given up with a card of 3 or lower; a one-rank edge on a pot of 9+; ties (what carries, or that the stakes are growing); the high-card count (one side holds 2+ more cards of 10 or higher). The last two rounds get a closing note, and choices in the forced last round get no comment. It describes what happened, never what a player should have done, in line with the persona copy rule. It does not use the coach's analysis, so it does not say what best play was; that would be a follow-up.
- **Other changes:** `ScoreChart` and `PrizeStrip` take optional names (default You / Bot, so the game screens are unchanged). New CSS block "Watch mode" in `styles.css`; phone layout is one column, text at least 0.7 rem.
- **Tests:** `watch.test.ts` (15: the swap and the observation each bot sees, names, round announcements, each commentary rule, labels, singular, the last round, at most three lines); `e2e/watch.spec.ts` (a full Expert v Skilled match stepped by hand with 13 commentary entries and the summary; fast autoplay and a new deal; same-tier names and Back to home; axe on the watch screen). Lint, 169 unit tests, build, 60 e2e (chromium and mobile-chromium) pass. Python untouched. Screenshots of the picker, the table mid-match and the end at 1366×860 and 390×844 checked; they found three wording bugs ("with a A", "takes the lead" in round 1, "1 points"), a header that showed the next round while the commentary described the last (it now reads "Played 04 / 13"), and the buttons crowding the chart.
- **Not verified:** real phones and Safari; two Experts at once on a slow phone (two workers, each loading the 660 KB Expert file, and Expert rounds 2 and 8 cost up to about 0.2 s each in Node); whether the commentary is useful to a beginner, since it was only read by me. A match left running on another tab keeps playing.

### 6.9 Achievements (2026-12-15)
- **What it does:** the home record gets an "Achievements · n of 12" list under the rating card. Each row shows the title, what it takes, and either "Earned <date>" or "Locked". The status is written out, so it doesn't rely on colour. A note says the round-level badges only count matches from this version on.
- **Badges (`game/achievements.ts`):** First win; Beat Pip, Juno, Mara and Sable (a win against each tier); Beat every rival; Clean sheet (a win with no tied round); Final pot (won the last round, win or lose); Big pot (a single pot of 20 or more, `BIG_POT`); On a roll (5 wins in a row, `WIN_STREAK_GOAL`); Daily habit (7 days in a row, `DAILY_STREAK_GOAL`); Regular (10 matches, `REGULAR_GOAL`).
- **Storage:** `MatchSummary` gains three optional fields, `ties`, `biggestPot` and `tookFinalPot`, set in `summarize()`. `PlayerData` gains an optional `achievements` list of `{ id, earnedAt }`, so the schema stays v1. Missing fields fall back to empty. On every match or daily save, `withAchievements()` adds newly earned badges with the save time as their date. An unlock is never removed, so a badge survives its match dropping out of the 100-match history. Older matches have no round fields, so they can't earn Clean sheet, Final pot or Big pot. That is why the note is there.
- **Tests:** `achievements.test.ts` (each rule's threshold, the sweep, round fields missing on old matches, unlocks keeping their first date, the stored unlock surviving a dropped match, validation) and two `storage.test.ts` cases (unlocks saved with the match's date and reloaded; saves without the field, and invalid or repeated unlocks dropped). Lint, 154 unit tests, build and 52 e2e (chromium and mobile-chromium) pass. Screenshots of the list at 1366×860 and 390×844 checked. The phone layout is one column.
- **Not verified:** real phones and Safari. The screenshots used seeded local data, not a played-out match, so the "Earned <date>" values for round-level badges come from the seed, not from play.
- **Follow-up:** 6.10 adds a results-page callout for the badges a finished match earned. It needs care, because a before/after diff would also flag old badges that get backfilled on the first save.

### 6.2 Your rating (2026-12-15)
- **What it does:** the home record starts with a "Your rating" card: an Elo number, "You play at about Skilled level", a ladder with Pip, Juno, Mara and Sable marked and the 80% range shaded, and a note on the range. Under 3 matches it says how many more are needed.
- **Method (`game/rating.ts`):** each saved match is one game against a tier of known Elo (win 1, draw ½, forfeit 0). The estimate is the posterior peak under a weak Normal prior (Casual, sd 300), found by bisection, so a perfect or empty record stays finite. The range is 1.28 posterior sd. Only the latest 50 matches count, so improvement shows. The level is the nearest tier by Elo.
- **Calibration:** `TIER_ELO` = 91 / 279 / 461 / 672, the Bradley–Terry ratings in `training/reports/league-tiers-v2/` (a random bidder = 0). Adjacent gaps are 188, 182 and 211, and each tier beats the one below about 0.75. If a release changes the tiers, update the numbers from its league report.
- **Tests:** `rating.test.ts` (9: minimum matches, tier order, an even record lands on its tier, direction, stronger opponents count more, finite extremes and range width, draws and forfeits, the 50-match window, nearest tier) and an e2e check in the record test. Lint, 140 unit tests, build and 52 e2e (chromium and mobile-chromium) pass. Python untouched. Screenshots at 1366×860 and 390×844 checked.
- **Limits:** the rating is only as good as the calibration, which is bot-vs-bot. Matches against one tier give a narrow view, since the ladder is 4 points. Above Sable's 672 the number extrapolates. Daily deals count as Sable matches. **Not verified:** real phones and Safari; whether the scale feels right to people.

### 6.3 Daily Deal (2026-12-15)
- **What it does:** a Daily Deal card sits between the hero and the rival picker. The deal is `dailySeed(date)`, a 32-bit FNV-1a hash of `gops-daily:YYYY-MM-DD`, so every device deals the same prizes. The date is the player's **local** calendar date, so the deal changes at their midnight (a UTC day would change it mid-afternoon in some places). The rival is always Sable (Expert). One try a day: once today's is finished, the card shows the result, the streak, and the share block instead of a Play button.
- **Share text:** `GOPS Daily 15 Dec vs Sable` / `won 50–41` / 13 squares (🟩 you took the pot, 🟥 the bot did, 🟨 tie, ⬛ rounds never played) / link to the page without query or hash. The results page and the home card show the grid, the text in a read-only box (also the copy fallback when the clipboard is blocked) and a "Copy result" button. The grid has a plain-words `aria-label`.
- **Streak:** days in a row with a finished deal, ending today or yesterday (so it stays alive until the day is over), plus the best streak and wins. It counts *playing*, not winning: Expert beats most people, and a win streak would almost always read 0.
- **Rules I chose:** the first result of a date stands. Leaving a daily match pauses it like any match (the Daily card then says "Resume today's deal"). Forfeiting it after at least one bid records it as played, a loss with the grid so far, so the deal can't be retried for a better grid; forfeiting before any bid records nothing. "Finish now" works on a daily and records what was played. "Rematch same deal" starts an ordinary practice match with the daily's seed, not a daily.
- **Storage (schema stays v1):** `PlayerData.daily` (newest first, at most 400, each validated by `isDailyResult`; older saves read as empty), and an optional `daily` date key on the saved match so a resumed match knows it is a daily. Reset local data clears both.
- **Key files:** `web/src/game/daily.ts` (seed, keys, stats, grid, share text), `components/DailyDeal.tsx`, `storage.ts` (`recordDaily`), `App.tsx` (`dailyMatch` state, `Deal.daily`, `recordDailyResult`), `styles.css`.
- **Tests:** `src/test/daily.test.ts` (11, including a pinned seed for 2026-12-15 so a refactor can't change everyone's deal, streaks across gaps, month, year and leap-day boundaries, the first result standing, grid and share text); e2e in `flows.spec.ts` (the daily seeds the saved match from `dailySeed`, resumes, finishes, shows the grid and the streak, no second try; a forfeit counts as played) and an axe run in `accessibility.spec.ts` for the played state (the unplayed card is covered by the existing home run). Lint, 131 unit tests, the build and 52 e2e (chromium and mobile-chromium) pass. Python untouched. Screenshots at 1366×860 and 390×844 checked; the grid first wrapped to two rows on desktop and was tightened.
- **Gotcha:** the pinned seed in the unit test was first a made-up number; the real output is 3547949947, now pinned. It guards against change, it isn't an independent check of the hash.
- **Not verified:** real phones and Safari; the clipboard button in a real browser (the e2e tests read the box, they don't press Copy); the emoji rendering on every OS; behaviour across a midnight rollover with the page open (the card recomputes the date on each render, but nothing re-renders at midnight by itself). The streak is local, so clearing browser data or switching device resets it.

### 6.1 Coach / post-game analysis
- **How a bid is graded:** `bot/analysis.ts` takes the matrix game the Expert plays in that position. That is the shipped round-1 matrix, the network search, or the exact endgame payoffs from 5 cards; `search.ts` gains `searchPayoff` for this. It solves the matrix and values each bid against the rival's equilibrium column mix, as an expected match score `(v + 1) / 2`. The loss is the best bid's value minus the played bid's value, so equilibrium bids lose 0.
- **Grades** (`game/review.ts`, `GRADE_LIMITS`, in win chance): best < 0.5%, good < 2%, inaccuracy < 5%, mistake < 12%, blunder above that. Rounds played after a clinch are `decided`, the 13th card is `forced`, and neither is graded or analysed. "Biggest mistakes" lists up to 3 bids that lost at least 2%, with best play's likeliest bids (≥ 10% each, at most 3) and whether the bid was too low, too high or in between.
- **Calibration** (12 games per style against an equilibrium-playing bot; share of bids losing ≥ 2 / 5 / 12 points of win chance): random 21 / 15 / 10%, noisy prize-matcher 6 / 3 / 3%, exact prize-matcher 3 / 1 / 1%, equilibrium 0. Mean total loss per game: 0.34, 0.10, 0.04 and 0.
- **Plumbing:** a new worker request `analyze` (`types.ts`, `bot.worker.ts`). `BotClient.analyze` loads the Expert's `.gmlp` next to the playing tier without switching the active model. Search engines expose `searchModel`. The results page runs the review only when the player presses "Review my bids", one round per request, so the bot can still answer a new match in between. The review is dropped when the match changes (`useMatchReview`). Done, it shows grade counts, the biggest mistakes, and a Coach column in "Round by round".
- **Hint:** on Beginner and Casual a "Hint" button by the hand heading. It names best play's bids (with shares when it mixes) and rings those cards in gold. It is cleared on the next round and on a new match (`matchNumber`), so a rematch of the same deal doesn't show a stale hint.
- **Tests:** `review.test.ts` (10 tests: round 1 agrees with the shipped openings to 1e-4 and the endgame with the bot's strategy to 1e-9, the sources by round, a blunder case, replay, grading, the decided rounds); a client test for loading the coach model alongside; `e2e/coach.spec.ts` (hint, review); a Casual/Skilled hint check in `tiers.spec.ts`; an axe run over the hint and the finished review. Lint, 120 unit, build, 46 e2e (chromium + mobile-chromium) and 169 Python tests pass. Screenshots checked at 1366×860 and 390×844. Below 380 px the grade tiles wrap to 3 columns so "Inaccuracy" fits.
- **Limits:** the measure is regret against an equilibrium rival, so it can't call out predictable play. An exact prize-matcher scores almost all "Best", even though the Expert beats it. The network rounds (2–8) are as accurate as the value net, so losses under about 1% there are noise. **Not verified:** speed on a real phone (in Node a full review takes about 0.5 s); the network rounds are the costly ones.

### 6.8 PWA / offline install
- `web/public/manifest.webmanifest` (relative `start_url`/`scope`, so it works under the `/GopsBot/` base) with icons `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, rendered from `favicon.svg` with Playwright's Chromium.
- `web/vite-plugin-offline.ts` runs in `closeBundle`, lists every file in `dist/` (except `sw.js`, maps, `og.jpg`), hashes them for the cache name, and writes `dist/sw.js`. The worker precaches everything on install (including the `.gmlp` models), serves cache-first, and answers every navigation (`?seed=…` challenge links too) with the cached `index.html`. Old caches are deleted on activate. No `skipWaiting`: a new version takes over once all tabs close, so a running page never mixes old and new hashed files.
- Registered in `main.tsx` only when `import.meta.env.PROD`.
- **Gotchas:** `cache.match` needs `ignoreVary: true`, because the preview server's `Vary` header made module-script requests miss the cache. Playwright now uses `serviceWorkers: 'block'` globally so `page.route` interception in other specs still works; `e2e/offline.spec.ts` opts back in.
- Verified: lint, 109 unit tests, 40 e2e (chromium + mobile-chromium) incl. an offline reload. **Not verified:** the install prompt on a real phone, and iOS Safari. No UI change, so no screenshots.

### 0.1 Baseline commit
- This folder started as an unconnected copy of the GitHub repo's "Init Commit" with no `.git` history, so it was committed fresh on `main`.
- On 2026-11-04 it was reconnected to `origin`:
  - my commits were rebuilt on top of `853548a Init Commit`;
  - GitHub's `main` was merged in;
  - the result was pushed as a normal (non-force) push.
- Commit hashes in the log below are from before that rebuild; `git log` has the current ones.
- **Kept from GitHub's `main`:** the 45 s model-load timeout (`bot/client.ts`), the e2e load-error message, the `mobile-chromium` Playwright project, the CI runner pin `ubuntu-24.04`, and the concurrency group `pages-v2`.
- **Replaced by task 3.2:** its own reveal rework (showdown and bot card flip).

### 0.2 League evaluation (`e1aad12`)
- `training/gops_rl/agents.py` holds all agents. The heuristics are `random`, `match-prize`, `match-prize+1`, `noisy-match`, `pot-aware`, `hoarder` and `aggressor`, alongside `PolicyAgent` (checkpoints, temperature) and `OnnxPolicyAgent` (shipped web models).
- `training/gops_rl/league_eval.py` and the CLI command `python -m training.gops_rl league`: round robin on paired deals with Bradley–Terry Elo and bootstrap CIs.
- The deterministic heuristics form rock-paper-scissors cycles, so treat the head-to-head matrix as the ground truth.

### 3.1–3.3 Table information, reveal, ledger (`15618b7`)
- `web/src/game/table.ts` holds prize statuses, points in play, and clinch detection. Because the 91-point total is odd, whoever reaches 46 has clinched.
- The reveal runs in two beats (flip, then settle). Tapping the table skips ahead.
- **Pre-existing mobile bug fixed:** the `.table` grid column grew to fit the hand, so the table was off-centre on phones. Keep `grid-template-columns: minmax(0, 1fr)`.

### 3.4 Mobile layout (`abc0d8a`)
The ledger is a bottom sheet below 920 px. On phones the hand wraps into two balanced rows, driven by the `--hand-row` CSS variable, and the minimum phone text size is 0.7 rem.

### 3.5–3.9 Keyboard, tap-again, resume, dialogs, thinking pause (`62ff7bf`)
- Matches are saved every round as seed + bids (`gops.match-in-progress.v1`) and replayed through the engine on load.
- Leaving a match pauses it. Starting a new match asks first, and forfeits count as losses.
- `web/src/components/useDialog.ts` is the shared modal behaviour: focus in, Tab trap, Escape, focus restore.

### 3.10 Settings (`3187f59`)
- Settings are reveal speed, card labels, tap-again and counting aids, stored in `PlayerData.settings`.
  - Older saves without a field fall back to defaults; schema stays v1.
- The **sound toggle is deferred to 4.3**, when sound exists.
- Fixed: Enter after closing a dialog reopened it, and modal close buttons were invisible.

### 1.1 Vectorized environment
- **New `training/gops_rl/vector_env.py`:**
  - `VectorGOPSEnvironment` steps N games in lockstep. Every game lasts `deck_size` rounds, so one round counter serves the whole batch.
  - State lives in NumPy arrays: hands `(N, 2, 13)`, unrevealed prizes, scores, carried pot, and a bid history.
  - `observe`, `legal_mask` and `reward` take one seat or one seat per game.
  - `mulberry32_shuffles` vectorizes the seeded shuffle with uint32 wraparound.
  - `deal_seeds` draws seeds one at a time, so the deals match the old per-game loop exactly.
- **`GOPSEnvironment` stays the reference.** `tests/test_vector_env.py` checks that the two agree exactly on shuffles, observations (own seat and mixed seats), masks, scores, carries, rewards and bid history. It covers random games on decks of 2, 5 and 13 with forced ties, plus the seed-42 fixture and illegal-bid rejection.
- **Agent API change:** `choose_batch(observations, masks, state: BatchState, players)`. `BatchState` holds per-game arrays (`current_prize`, `carried_pot`, `scores`) instead of a list of `GameState`.
  - The heuristics are vectorized with the same tie-break rules. `_nearest` picks the lowest or highest card among the exact-distance ties.
- **`arena.play_matchup` and `ppo.collect_rollout` use the vector env.**
- **New CLI command:** `bench-env`.
- **Verification:**
  - A league with five deterministic heuristics plus ONNX Expert gives bit-identical records before and after, on 13- and 7-card decks.
  - Rerunning the full release league reproduces 90 of 110 matrix cells of `league-release-v1` exactly. Only pairs involving `random` differ, because its RNG is now drawn as one array. The largest difference is 0.011, and every rating stays within its CI. `noisy-match` still matches exactly, because NumPy's `normal(size=N)` gives the same stream as N scalar draws.
  - The first rollout step's observations equal the old rollout's for the same RNG seed.
- **Speed:** 60–95× for the env alone. The release league takes 7 s instead of 278 s. Rollouts run at 1.2k → 14k games/s.
- **For 1.6:** speeding up rollouts further means trimming torch overhead (`Categorical` construction, thread count), not env work.

### 1.2 Configurable reward
- **`vector_env.shape_reward(margin, maximum, kind)`** and `VectorGOPSEnvironment.reward(players, kind="margin")` support three kinds:
  - `margin`: margin ÷ maximum score, the old reward and still the env default;
  - `win_loss`: +1/0/−1;
  - `mixed`: `win_loss` + 0.1·`margin`.
- **`PPOConfig.reward`** defaults to `mixed` and is validated in `__post_init__`. It's set explicitly in `ppo.yaml` and `smoke.yaml`, and stored in `run.json` and in each checkpoint's config.
- **Reward-independent metrics:** `metrics.jsonl` now logs `scoreRate` (the learner's win = 1, draw = ½ rate in the rollout) and `meanMargin`, and the console prints `score=`. `meanReturn` depends on the reward kind, so compare runs on these instead.
- **Tests:** `training/tests/test_rewards.py` covers each kind, both seats, config validation, and rollout returns. The smoke test checks that `run.json` and `metrics.jsonl` record the reward and score rate.
- **Reward A/B** (one seed each, v1 hyperparameters otherwise, 2,000-game league):
  - **40 updates × 256 games (10k):** `margin` learns fastest (+327) against `mixed` (+231) and `win_loss` (+226). The win/loss signal is sparser early on.
  - **200 updates × 256 games (51k):** `margin` +419, `mixed` +416, `win_loss` +407 (CIs about ±8). `mixed` vs `margin` is 0.49 head to head.
  - Against v1 Expert: `margin` 0.63, `mixed` 0.71, `win_loss` 0.72. Against `match-prize`: 0.53, 0.57 and 0.51.
  - **Takeaway:** keep `mixed`. `margin` gets a head start, but the gap disappears within about 50k games. The win/loss-weighted rewards win more often against Expert at a similar margin.
  - **For 1.6:** to settle the reward, run a two-seed A/B at full scale. These runs used a single seed.

### 1.3 Opponent league
- **New `training/gops_rl/opponents.py`:**
  - `OpponentPool.plan()` splits each rollout into `OpponentGroup`s:
    - `self` (`self_play_fraction`, 0.5);
    - `heuristic:<name>` (`heuristic_fraction`, 0.175, split evenly over `heuristic_opponents` = `match-prize`, `noisy-match`, `pot-aware`);
    - `snapshot:<file>`, the rest. These are `snapshots_per_update` (4) PFSP draws.
  - Until the first snapshot exists, the snapshot share is played as self-play.
  - `PFSPTracker` keeps an EMA (0.25) of the learner's score rate against each snapshot. A snapshot's sampling weight is `max((1 − x)^pfsp_exponent, 0.02)`, and unseen snapshots start at x = 0.5. The tracker persists to `<run>/pfsp.json`, so it carries over to `--resume`.
  - Snapshot models are loaded once and cached.
- **`ppo.collect_rollout(model, groups | model, …)`:**
  - Each group gets its own `VectorGOPSEnvironment`. The learner does one forward pass over all groups per round, then each opponent answers its own games.
  - `Rollout.opponent_results` records `{group: (learner score rate, games)}`. `metrics.jsonl` stores it under `opponents`, and the console prints the self and heuristic rates.
- **Config:** `historical_opponent_probability` is gone. `from_yaml` raises a clear error if an old config still has it.
- **Tests:** `training/tests/test_opponents.py` covers split counts, PFSP ordering, the weight floor and persistence, plan shares with and without snapshots, PFSP sampling following recorded results, per-opponent rollout results, and config validation.
- **A/B** (200 updates × 256 games, mixed reward, 2,000-game league):
  - **Variants:** the old 1.2 pool (80% self, 20% uniform snapshots) on seeds 1 and 2, run from a worktree of the 1.2 commit; the new league on seeds 1 and 2; and the new league without heuristics on seed 1.
  - **Elo:** base +440/+422, league +432/+426, no heuristics +413. Head to head the learned bots are all 0.47–0.53, so there's no strength difference at this budget.
  - **Against the training heuristics:** the league beats `match-prize` 0.69/0.67 (base 0.55/0.57), `match-prize+1` 0.66/0.65 (base 0.59/0.55), and `pot-aware` 0.93.
  - **Against `hoarder`, which isn't in the pool:** the league is worse, 0.54/0.49 against base 0.76/0.60.
  - **PFSP without heuristics loses to `match-prize` (0.39).** Training against heuristic opponents is what teaches the bot to punish human-like play.
  - **All six non-random heuristics in the pool** (seeds 1 and 2): the best Elo, +443/+440, with no heuristic below 0.52 and `aggressor`/`hoarder` at 0.74–0.83. But it does worse against `match-prize` (0.59/0.54) and v1 Expert (0.63/0.61, against 0.71/0.66 for the league). I kept the plan's three-heuristic default.
  - **For 1.6:** re-run the three-heuristic vs six-heuristic pool A/B at full scale.
  - **Caveat:** Elo is partly circular here, because the league is mostly heuristics. The non-circular measures are the head-to-heads against the other learned bots and against v1 Expert.

### 1.4 Schedules and GAE
- **Schedules in `ppo.py`:**
  - `linear_schedule(start, end, update, updates)`: `start` at update 1, moving linearly towards `end`.
  - `PPOConfig` gains `final_learning_rate` (default `None`, which keeps the LR constant), `final_entropy_coefficient` (0.002), `gamma` (1.0) and `gae_lambda` (0.95).
  - The LR is set on the optimizer each update, and the entropy coefficient is passed to `ppo_update`.
  - Both depend only on the update number, so `--resume` continues them exactly; a test covers this.
  - `metrics.jsonl` logs `learningRate` and `entropyCoefficient`.
- **GAE:** `generalized_advantages(values (T, N), final_rewards (N,), γ, λ)` returns the advantages and the TD(λ) returns (advantages + values). The returns are the value targets.
  - `Rollout.advantages` carries the advantages. When it's `None`, `ppo_update` falls back to returns − values.
  - Tests check that λ = 1 gives R − V, that λ = 0 gives one-step TD, and that the result matches the explicit λ-sum over 13 steps.
  - The 1.2 rollout test now pins λ = 1, since it asserts Monte-Carlo returns.
- **A/B** (200 updates × 256 games, 1.3 league defaults otherwise; Elo from 2,000-game leagues):

  | Variant | Elo | Head to head vs 1.3 |
  |---|---:|---|
  | 1.3 baseline, seeds 1 and 2 | +447/+439 | — |
  | GAE only, seeds 1 and 2 | +473/+456 and +428 | 0.53–0.57 |
  | GAE + entropy annealing | +464 | 0.54–0.59 |
  | GAE + LR decay to 0 | +353 | 0.39–0.40 |
  | Full plan (all three), seeds 1 and 2 | +348/+330 and +396 | 0.24–0.43 |
  | Schedules without GAE | +350 | 0.36–0.37 |

  The GAE seed-1 run and the full-plan seed-1 run were each rated in both leagues, which is why they show two Elo values.
  - GAE only also scores 0.78–0.80 against `hoarder`.
  - **Conclusion:** GAE helps and entropy annealing is neutral to positive, so both are on by default. LR decay to 0 roughly halves the total learning at this budget, so it's opt-in.
  - **For 1.6:** A/B a late or partial LR decay (for example to 0.3× over the last 20% of updates) on the long run.
- **Gotcha:** float rounding means the λ-returns at λ = 1 equal R only to about 1e-7, so tests compare rounded values.

### 1.5 Observation v2 and network options
- **Observation v2 (60 features)** is v1 plus four features. With P = 91 − both scores (the points in play, the same as `pointsInPlay` in `table.ts`):
  - 56: (own − opp)/91;
  - 57: P/91;
  - 58: (carry + current prize)/P;
  - 59: `clinch_need`/91, where `clinch_need = max(0, ⌊(opp + P − own)/2⌋ + 1)`. A value above P means the player can't clinch.
- **Python:**
  - `environment.py` has `OBSERVATION_SIZES = {1: 56, 2: 60}`, `observation_size`, `observation_version_for_size` and `clinch_need`.
  - `observe(player, version=1)` exists in both envs. Version 1 stays the env default, so nothing that's already shipped changes.
- **Version routing:**
  - Every agent has an `observation_version`: `PolicyAgent` takes it from the checkpoint config, `OnnxPolicyAgent` from the ONNX input width, and heuristics use 1. `arena.play_matchup` gives each side its own version.
  - The learner in a PPO rollout uses `model.observation_version`, and snapshots keep theirs.
- **Network:** `ActorCritic(hidden_size, observation_size, architecture, hidden_layers)` plus `ActorCritic.from_config(checkpoint config)`.
  - The architecture is `tanh` (the v1 layout, so old checkpoints still load) or `relu-layernorm`.
  - `PPOConfig` gains `observation_version` (default **2**), `architecture` (`tanh`) and `hidden_layers` (2).
- **Export:** builds the net from the checkpoint config. It writes `observationVersion` per entry and `observationSize` from the models, and requires all tiers to share one version. ONNX parity for v2 is 2–4e-6 for both the tanh and the LayerNorm net.
- **Schema:** `contracts/model-contract.schema.json` now allows `observationSize` 56 or 60 and `observationVersion` 1 or 2.
- **Fixture:** `contracts/fixtures/observation-v2.json` holds the bot-seat v1 and v2 observations for all 13 rounds of the seed-42 match; round 7 ties, so a carry is covered.
  - It's generated by `training/gops_rl/contracts.py` (`python -m training.gops_rl write-fixtures`).
  - `test_observation_contract.py` asserts the file is up to date and that the vector env reproduces it.
- **Web:**
  - `observation.ts` has `OBSERVATION_SIZES`, `isObservationVersion`, `clinchNeed`, and `encodeBotObservation(state, version = 1)`.
  - `App.tsx` checks the entry's `observationVersion` against the manifest's `observationSize`, and encodes in that version.
  - The worker's tensor shape is `[1, observation.length]`, and `ModelManifest.observationSize` is now a `number`.
  - `observation.test.ts` checks both versions against the fixture exactly (float32), for every round.
- **Checks:**
  - The v1 league snapshot from 1.1 (deterministic heuristics plus ONNX Expert) is still bit-identical.
  - Web: lint, 28 unit tests, build, and 8/8 e2e (chromium and mobile-chromium) pass.
  - **Not exercised:** a v2 model running in the browser. No v2 model ships yet, so the browser path is covered only by the unit tests and the generic tensor shape.
- **A/B** (200 updates × 256 games, 1.4 defaults, 2,000-game league; seeds 1 and 2):

  | Variant | Elo | Head to head vs v1 |
  |---|---|---|
  | v1 obs, tanh 128×2 | +440/+442 | — |
  | v2 obs, tanh 128×2 | +443/+449 | 0.51–0.58 (mean 0.54) |
  | v2 obs, ReLU/LayerNorm 256×3 | +451/+409 | 0.48–0.57 (mean 0.53) |

  - Against v1 Expert, all of them score 0.59–0.68.
  - **Decision:** default to v2. The bigger net is inconclusive at this budget and costs about 4× the compute per step.
  - **For 1.6:** A/B tanh 128×2 against ReLU/LayerNorm 256×3 at full scale.
- **For 2.4 (pure-TS MLP):** if a `relu-layernorm` model ships, the TS MLP has to implement LayerNorm (eps 1e-5, with its affine weights).

### 0.4 Exact solver for small decks
- **`training/gops_rl/solver.py`:**
  - `solve_matrix_game`: a pure saddle-point check, then tableau simplex with Bland's rule. There's no SciPy in the venv, so it's built in. Tests check the equilibrium certificate on 300 random matrices.
  - `ExactSolver(deck_size, reward)`: memoized backward induction. One position is (own hand, opponent hand, face-down prizes, carry, margin) as bitmasks.
    - Bids only matter through comparisons, so both hands are relabelled by rank in their union. Under the `margin` reward the margin is dropped from the key, and under `win_loss` positions that are already decided are cut off.
    - `value`, `strategy` (after a reveal), `opening`, `game_value`. Every deck size and reward gives a game value of exactly 0.
    - Sizes: 5 cards, 3.4k positions in 0.2 s; 6 cards, 26k in 2.3 s; 7 cards, 53k (margin, 10 s) or 200k (win_loss, 26 s).
  - `ExactSolverAgent`: plays the equilibrium (decodes v1 observations). `best_response(agent, deck_size, reward)`: enumerates every position round by round, queries the agent in batches, and backs up the best responder's values. It takes 2 s at 5 cards (45k nodes) and 40 s at 6 (700k).
  - `BestResponseAgent` plays the computed response. `exploitability_report` and its Markdown renderer add a simulated score against the exact solver.
- **Agents:** `agents.action_probabilities(agent, …)` returns each agent's exact bid distribution:
  - `PolicyAgent` (its sampling was refactored and is unchanged), `OnnxPolicyAgent`, `RandomAgent` and `NoisyMatchAgent` compute theirs. Noisy-match uses the normal CDF over midpoints, and the test checks it against sampling.
  - Deterministic heuristics become one-hot rows. Stochastic agents without the method raise an error.
- **`VectorGOPSEnvironment.from_positions`:** builds an env at arbitrary positions that share a round number (future prizes come out in ascending order). The test checks it reproduces a real mid-game in v1 and v2.
- **CLI:** `solve --deck-size N --reward K`, and `exploitability --deck-size N [--checkpoints DIR] [--agent SPEC] [--heuristics …] [--versus-games 1000] [--output DIR]`.
- **Tests:** `test_solver.py` has 20 tests. They cover:
  - LP certificates and the utilities matching `shape_reward`;
  - zero game values for 2–5 cards and every reward;
  - relabelling giving the same values;
  - the equilibrium being unexploitable (best-response value 0 for all three rewards);
  - deterministic heuristics being fully exploitable (1.0);
  - the best-response value matching 20k simulated games against random;
  - policy probabilities.

  80 Python tests pass in total.
- **Sanity check of the PPO pipeline** (`training/configs/deck5.yaml`: 5 cards, 400 updates × 256 games, 1.5 defaults). The report is in `training/reports/exploitability-deck5-sanity/`.
  - Simulated play confirms the exact numbers: the best response scores +0.9987 over 20k games against the final checkpoint, against an exact value of +0.9985.

  | Agent (5 cards, win_loss) | Exploitability | Score vs exact solver |
  |---|---:|---:|
  | exact solver | 0.000 | 0.499 |
  | random | 0.803 | 0.242 |
  | noisy-match | 0.695 | 0.382 |
  | deterministic heuristics | 1.000 | 0.29–0.47 |
  | PPO update 25 | 0.794 | 0.307 |
  | PPO update 100 | 0.981 | 0.468 |
  | PPO update 400 | 0.999 | 0.452 |

  - **Finding:** PPO gets close to equilibrium *strength* (0.45–0.47 against the solver) while becoming almost fully *exploitable*. It collapses to near-deterministic play (entropy 0.05 nats per decision; the maximum is about 0.96), and the equilibrium is mixed (for example, prize 2 → bid 1/2/3 with 0.11/0.62/0.28).
  - **Ablations** (exploitability at update 400, then score against the solver):

    | Variant | Exploitability | Score vs solver |
    |---|---:|---:|
    | entropy 0.02 flat | 0.992 | 0.44 |
    | entropy 0.05 flat | 0.991 | 0.45 |
    | self-play only | 0.992 | 0.45 |
    | LR decay to 0 | 0.982 | 0.47 |
    | entropy 0.2 flat | 0.65 | 0.42 |

    With entropy 0.2, entropy holds at about 0.57 nats, but exploitability plateaus at 0.64–0.70.
  - Raising the temperature doesn't help: T = 3 gives 0.93.
  - **Calibration:** the equilibrium blended with ε random play is 0.013 / 0.067 / 0.13 / 0.29 exploitable at ε = 0.01 / 0.05 / 0.1 / 0.25.
  - **Meaning:** this is the known non-convergence of policy-gradient self-play in games with mixed equilibria. It may matter less against humans than the number suggests, but a near-deterministic Expert can be learned and exploited, and 0.3 will measure that at 13 cards.
  - **Fix candidates for a new task:**
    - magnetic mirror descent or R-NaD-style KL regularization toward a slowly updated magnet policy;
    - NFSP-style distillation of the average policy;
    - exact search at play time. 2.2 can reuse `ExactSolver(13)`: its bitmask API already takes arbitrary 13-card endgames.

    A natural done-when check: 5-card exploitability < 0.2 with no loss of strength against the solver.

### 1.8 Converging toward the equilibrium: value iteration plus depth-1 search
- **Added after 0.4** (the user chose "fix before 1.6"). *Done when:* 5-card exploitability < 0.2 with no loss against the exact solver.
- **Policy-side attempts all failed** (5 cards, 400 updates × 256 games, exploitability at update 400):
  - **Magnet KL** (`magnet_coefficient` / `magnet_interval` in `PPOConfig`; exact per-state KL to a magnet, kept as an opt-in):
    - uniform magnet: α 0.05 → 0.99, α 0.2 → 0.65 (the same as entropy 0.2);
    - moving magnet (replaced every 50 or 25 updates): 0.96 and 0.999.
  - **Checkpoint averaging:** the per-state average of all checkpoints is still 0.96 exploitable (0.61 for the entropy-0.2 run), so the policy isn't circling the equilibrium.
  - **Coverage:** 30–60% of games against random bidders, or all 7 heuristics at 50%, gave 0.85–0.99.
  - **Diagnosis:** the PPO policy is near-pure *at the opening*, which every game visits.
    - Prize 2 → bid 1 (97%); the equilibrium mixes 1/2/3 at 10/62/28%. Prize 5 → bid 5 (100%); the equilibrium is 1/3/5 at 17/33/50%.
    - Hybrids that play PPO in a single round and the equilibrium elsewhere are already 0.39–0.55 exploitable.
    - This is policy-gradient self-play spiralling out to near-pure strategies.
- **What works: a value function plus matrix-game search.** Nothing in GOPS is hidden, so V(position) is enough.
  - **Search over exact values** is exactly unexploitable. Adding Gaussian noise to them gives 0.014 / 0.037 / 0.092 / 0.155 at sd 0.02 / 0.05 / 0.1 / 0.2. Search tolerates noise, but not bias.
  - **Search over the PPO critic** (a biased estimate under PPO's own play) gives 0.68, or 0.51 for the entropy-0.2 run.
- **`training/gops_rl/search.py`:**
  - `ValueSearchAgent` (from a model or with `from_checkpoint`). For each (own, rival) bid pair it averages V over the next reveal; in the last round it uses the exact reward. It solves the matrix with `solve_matrix_game` and samples.
  - `solve()` returns the distributions and the game values. `sample_bids` handles exploration.
  - Agent spec `search:<ckpt>` works in `league` and `exploitability`.
- **`training/gops_rl/value_iteration.py`** (`train-value`, `training/configs/value-deck5.yaml`), Shapley value iteration with a net:
  - Each iteration plays 1,000 search self-play games with a frozen copy of the net, both seats, with 20% random bids.
  - Each position's target is the value of its solved matrix game.
  - It fits the value head of an `ActorCritic` (64×2 tanh, obs v2, `win_loss`) on the last 3 iterations, for 20 epochs.
  - Checkpoints carry `kind: value-iteration`.
- **Results on 5 cards** (`training/reports/exploitability-deck5-value-search/`):
  - Exploitability is 0.49 / 0.18 / 0.13 / 0.11 / 0.094 / **0.076** at iterations 5 / 10 / 15 / 20 / 25 / 30, at about 4.4 s per iteration.
  - The search bot scores **0.502** against the exact solver (PPO 0.44) and **0.533** head to head against PPO.
  - Against random, match-prize, noisy-match and pot-aware it scores 0.76 / 0.66 / 0.63 / 0.61, close to the exact equilibrium's 0.76 / 0.63 / 0.63 / 0.56. PPO, which trained on those heuristics, exploits them harder (0.79 / 0.66 / 0.70 / 0.83).
  - **For 2.3:** an equilibrium bot is safe but doesn't punish weak play. Persona tiers could add exploitation on top, for example by blending in a PPO policy.
- **6 cards:** 6 cards (30 iterations, 6.7 s each): the search bot scores 0.499 against the 6-card exact solver (random scores 0.222) and 0.576 against match-prize. An exact best response against search bots isn't practical at 6 cards yet.
- **Tests:** `test_magnet.py` (4 tests) and `test_search.py` (5 tests: exact values give 0 exploitability under two rewards, sampling and exploration, a value-iteration smoke run, the agent spec). 89 Python tests pass.
- **Before 13 cards (1.6):**
  - `ValueSearchAgent.payoff_matrices` builds child positions in a Python loop, up to 13·13·12 = 2,028 per position at 13 cards, so vectorize it first.
  - An exact best response against search bots is only practical up to 5 cards (8 s); at 6 cards, use the score against the solver.
  - The browser needs the TS side of 2.1: a pure-TS MLP (2.4), the child construction, and regret matching or an LP.

### 1.6 Long run, slice 1: 13-card search, stop limits, pilots (run in progress)
- **The user chose** (2026-11-04) to keep the done-when (≥ 0.75 vs match-prize, ≥ 0.95 vs random, ≥ 0.85 vs old Expert), with a stop limit in case it's never reached.
- **Vectorized `ValueSearchAgent.payoff_matrices`:**
  - Every game in a batch shares the round, so the children are a dense (game, own bid, rival bid, reveal) grid. They're built with numpy broadcasting in chunks of `children_per_chunk` (65,536) child positions.
  - It now returns `(cards (N, k), matrices (N, k, k))`.
  - The results are identical to the old loop (max difference 0 on 5- and 13-card random positions), and 5× faster at 13 cards. Round 1 for 500 games (1M children) takes 0.84 s, split about evenly between `observe`/`from_positions` and the MLP.
  - The scalar LP needs about 0.33 ms per 13×13 game, so it doesn't need batching.
- **`train-value` additions:**
  - Config fields `evaluation_opponents` (agent spec → target score rate), `evaluation_games`, `evaluation_seed` and `exploitability_max_deck`.
  - Stop limits `max_hours` and `patience`, alongside `iterations`.
  - Each evaluation saves a checkpoint (now with the optimizer state); `best.pt` keeps the best worst-target margin, and `summary.json` records the stop reason.
  - `--resume <checkpoint>`.
- **Pilots** (13 cards, 30 iterations × 500 games, evaluated over 250 deals per seat), scores vs random / match-prize / old Expert at iteration 30:

  | Pilot | Setting | Random | Match-prize | Old Expert | Per iteration |
  |---|---|---|---|---|---|
  | A | 128×2 | 0.82 | 0.57 | 0.55 | 17 s |
  | B | 256×3 | 0.84 | 0.53 | 0.58 | 45 s |
  | C | 128×2, exploration 0.1 | 0.80 | 0.56 | 0.57 | |
  | D | 128×2, 2,000 games | 0.82 | 0.56 | 0.57 | |

  - D was stopped at iteration 15, so its row is from iteration 15.
  - All four level off around the same numbers after about 15–20 iterations; values back up one round per iteration.
- **The match-prize target is probably out of reach for equilibrium play.** The *exact* equilibrium on 3 / 4 / 5 / 6 / 7 cards scores:
  - 0.59 / 0.65 / 0.63 / 0.61 / 0.58 vs match-prize, with no upward trend as the deck grows;
  - about 0.76 vs random and 0.59–0.67 vs noisy-match.

  An equilibrium bot doesn't try to exploit fixed strategies; `match-prize+1` beats match-prize 0.99 by doing exactly that. The stop limits exist for this reason. For comparison, short PPO runs beat old Expert 0.63–0.72 (1.2), so exploitation (personas in 2.3, or search against an opponent model) is the likely way to the targets.
- **The run:** `value-deck13.yaml`, 256×3 tanh, 2,000 games per iteration, buffer of 4 iterations, about 90 s per iteration. It evaluates every 10 iterations over 1,000 deals per seat against random, match-prize, old Expert and noisy-match. It stops at the first of: all targets met, 300 iterations, 8 h, or 6 evaluations without improving the worst target margin.
- **Tests:** three more in `test_search.py` (targets-met stop, time limit plus resume, chunking invariance). 92 Python tests pass.
- **Remaining for 1.6:**
  - wait for the run to stop;
  - run `league --games 3000` with `search:training/runs/value-deck13/best.pt` against the v1 release and the heuristics, and write `training/reports/league-value-deck13/`;
  - compare against `league-release-v1`, record the numbers here, and tick 1.6 with a note on which targets were met.

### 1.6 Long run, slice 2: the 13-card results (targets missed, task still open)
- **The value run didn't reach a stop limit.** The user stopped it by hand at iteration 135, after about 4.5 h, so there's no `summary.json`. `best.pt` is iteration 120 (worst-target margin −0.266).
  - It wasn't going to reach the targets: the curve is flat from about iteration 40.
  - The real cost was about 112 s per iteration plus 178 s per evaluation, or about 2 min per iteration overall, not the 90 s estimated. 300 iterations would have taken about 10.5 h, past the 8 h limit.
  - `patience` wouldn't have helped much. Any rise in the worst margin counts as an improvement, and iteration 120's gain over iteration 70 (0.008) is within evaluation noise. A future long run should use a minimum improvement.
- **League:** `training/reports/league-value-deck13/` (13 agents, 3,000 games per seat, 54 min). Search plays about 45 games/s.
- **PPO baseline:** `training/configs/ppo-deck13-baseline.yaml`, 1,050 updates × 256 games = 269k games, the same budget as the value run's 270k, in **4.5 min** on CPU. Tanh 128×2, obs v2, 1.4 defaults.
  - `training/reports/league-ppo-deck13-baseline/`: PPO against the full field, without search.
  - `training/reports/league-search-vs-ppo/`: the two head to head. They're separate because search makes a full league slow.

  | Opponent | Target | Search (i120) | PPO (270k) |
  |---|---:|---:|---:|
  | match-prize | 0.75 | 0.545 | 0.692 |
  | random | 0.95 | 0.822 | 0.885 |
  | old Expert | 0.85 | 0.571 | 0.721 |
  | noisy-match | | 0.541 | 0.695 |
  | match-prize+1 | | 0.562 | 0.813 |
  | aggressor | | 0.517 | 0.892 |
  | hoarder | | 0.602 | 0.709 |
  | pot-aware | | 0.605 | 0.943 |
  | Elo | | +344 | +509 |

  Each column's Elo comes from its own league, so compare the head-to-heads rather than the two ratings. Search and PPO weren't in the same full league.
- **Search vs PPO head to head: search wins 0.547 over 6,000 games**, even though PPO outscores it against everyone else. PPO's mean margin in that match is +1.5.
- **More value iterations don't help:** i120 vs i40 is 0.507 (standard error about 0.0065, a tie), both rate +344. The last 80 iterations, about 2.7 h, gained nothing measurable.
- **What the numbers mean:**
  - Search behaves like an equilibrium bot: hard to beat, but it doesn't exploit. It beats every other agent, yet 0.82 vs random and 0.605 vs `pot-aware` (which the top heuristics beat at 0.96–0.99) are far below what its opponents manage.
  - It wins narrowly and loses big. Against several opponents the score rate is above 0.5 and the mean margin is negative (noisy-match 0.54 at −3.0, match-prize 0.54 at −3.7), which is what a `win_loss` value function should do.
  - The Elo understates search, because a heuristic-heavy league rewards beating weak bots. The head-to-heads are the fairer measure.
  - PPO's numbers are partly flattered by training on `match-prize`, `noisy-match` and `pot-aware`, but it also does well against opponents it never saw: old Expert 0.72, `match-prize+1` 0.81, `aggressor` 0.89, `hoarder` 0.71.
  - The targets look like a measure of exploiting weak play, not of strength. An unexploitable bot can miss them by design.
- **For 2.3:** the two bots suit different jobs. PPO is the natural Skilled tier and a good source of exploitation; search is the natural Expert base. Not yet known: how a blend performs, and how exploitable PPO is at 13 cards (it was nearly fully exploitable on 5 cards, and 0.3 measures this).
- **Remaining for 1.6:** the plan's original PPO scale (2k–5k updates × 1,024 games) was never run, because 1.8 replaced it. 2,000 updates × 1,024 games would take about 35 min at this speed. Decide whether to run it, then tick 1.6 with a note on which targets were met.
- **Not verified:** PPO's exploitability at 13 cards, and how either bot does against real people.

### 1.6 Long run, slice 3: full-scale PPO (task closed, targets partly met)
- **The run:** `training/configs/ppo-deck13.yaml`, 2,000 updates × 1,024 games = 2.05M games, **19.4 min** on CPU (about 1,760 games/s, so faster than the 35 min estimated). Otherwise the same as the baseline.
- **The final checkpoint was worse than the 270k baseline**, not better, against most fixed opponents: 0.82 vs random (0.90), 0.63 vs old Expert (0.73), 0.47 vs `aggressor` (0.89). It still beats the baseline 0.71 head to head.
- **Checkpoint sweep:** all 82 checkpoints of both PPO runs against eight fixed opponents, 1,000 deals per seat, seed 5555, in 70 s. The script was a scratch file and isn't in the repo.
  - PPO cycles. Over the second half of each run the score vs match-prize has a standard deviation of 0.06–0.07 between checkpoints, against about 0.01 of sampling noise.
  - Over the long run's second half, the mean is 0.79 vs random and 0.65 vs old Expert. Score vs random falls from 0.90 at update 250 and doesn't come back.
  - No checkpoint reached the random or Expert target. The sweep's maxima, which are selection-biased, were 0.924 and 0.767.
- **Picks re-measured on the league's deals** (seed 9182, not used to pick them). They held up, so selection bias is small. `training/reports/league-ppo-deck13/`:

  | Agent | Random (0.95) | Match-prize (0.75) | Old Expert (0.85) | Elo | vs search |
  |---|---:|---:|---:|---:|---:|
  | `ppo-deck13` u350 | 0.860 | **0.788** | 0.750 | +458 | 0.443 |
  | baseline u1050 | 0.896 | 0.680 | 0.726 | +448 | 0.453 |
  | baseline u825 | 0.867 | **0.752** | 0.702 | +433 | 0.446 |
  | `ppo-deck13` u2000 | 0.816 | 0.719 | 0.633 | +417 | 0.471 |
  | search i120 (other league) | 0.822 | 0.545 | 0.571 | +344 | — |

  The Elo values for the PPO rows come from one league; search's comes from another, so compare head-to-heads. Search matches: `league-search-vs-ppo/`, `league-search-vs-ppo-2m/` and `league-search-vs-ppo-picks/`.
- **The PPO bots aren't transitive.** u2000 beats u350 0.60, u1050 0.71 and u825 0.70, u350 beats u1050 0.65 and u825 0.77, and u1050 beats u825 0.61. So u2000 is the best of them against PPO and the weakest against most other opponents. Each generation learns to beat recent versions of itself. PPO training doesn't produce a steadily stronger bot here, and any PPO score against a single opponent says little.
- **Outcome for the done-when:** of the three targets, only match-prize was met, by u350 and u825. Random and old Expert were not met by any bot on the league's deals. Ticked under the stop-limit rule the user set on 2026-11-04, with the misses recorded here. The reason for stopping is that neither more search iterations nor more PPO updates improved these numbers.
- **For 1.7:** select checkpoints by a sweep, not the last update, and gate on several opponents. The gaps between PPO checkpoints are as large as the gaps the gates are meant to measure.
- **For 2.3:** `ppo-deck13` u350 is the best single PPO checkpoint so far. Search is still the only bot with a winning record against all of them. `training/runs/` is gitignored, so these checkpoints exist only on this machine; copy any that a release needs.
- **Not verified:** exploitability of any 13-card bot (0.3 measures this), and play against real people. Each PPO run used one seed, so which checkpoint comes out best is partly luck.

### 0.3 Best-response probe
- **`training/gops_rl/probe.py`, CLI `probe`:** a fresh PPO agent (tanh 128×2, obs v2, `win_loss`) plays only the frozen target, by default for 300 updates × 512 games = 154k games. Its greedy play is checked 6 times on 500 deals per seat. The best snapshot is then scored on 2,000 held-out deals per seat.
  - Greedy, because a fixed target always has a deterministic best response.
  - Exploitability = 2 × score − 1, the scale of the exact solver's `win_loss` value. It can dip just below 0 when the probe finds nothing.
  - Training, snapshot checks and the reported score use separate deals.
  - `--exact` adds the true exploitability on small decks. Any agent spec works, including `search:` and `onnx:`.
- **Old field renamed:** `exploitabilityProbe` was only `0.5 − worst baseline score`. It's now `worstBaselineShortfall` in `arena.py` and in the shipped `web/public/models/evaluation.json`, which nothing reads.
- **Validation on 5 cards** (`training/reports/probe-deck5-validation/`, 200 updates × 256 games, 15 s per target, 43 s for search):

  | Agent | Probe | Exact |
  |---|---:|---:|
  | match-prize | 1.000 | 1.000 |
  | random | 0.745 | 0.803 |
  | noisy-match | 0.546 | 0.695 |
  | PPO, update 400 | 0.989 | 0.999 |
  | search, 30 iterations | −0.039 | 0.076 |

  It's a real lower bound: it never exceeded the exact value, and it ordered every agent correctly. It misses 0.0–0.15. It missed search's small true edge entirely, so a result near 0 doesn't prove a bot is unexploitable.
- **13 cards** (`training/reports/probe-deck13-ppo/` and `probe-deck13-search/`, default budget, about 90 s per target, 64 min for search):

  | Agent | Probe score | 95% CI | Exploitability | Probe's mean margin |
  |---|---:|---|---:|---:|
  | match-prize | 1.000 | 1.000–1.000 | 1.000 | +59.3 |
  | PPO 270k, final | 0.989 | 0.986–0.993 | 0.979 | +27.9 |
  | noisy-match | 0.977 | 0.973–0.982 | 0.955 | +27.6 |
  | old Expert | 0.964 | 0.958–0.969 | 0.927 | +27.1 |
  | PPO 2M, update 350 | 0.950 | 0.944–0.957 | 0.901 | +20.4 |
  | PPO 2M, final | 0.878 | 0.868–0.888 | 0.756 | +22.4 |
  | **search, iteration 120** | **0.467** | 0.452–0.483 | **−0.066** | +1.1 |

- **What it means:**
  - **Search is on another level for robustness.** The same budget that scores 0.88–1.00 against every other bot tested loses to search. PPO's league scores overstated it: update 350, the best all-rounder in 1.6, loses 95% of games to an opponent trained in 90 s.
  - **That explains the 1.6 trade-off:** PPO bots beat fixed opponents well but have large holes, which a person could learn to find. Search doesn't exploit anyone, but gives little away.
  - **PPO's 2M final is the sturdiest PPO** (0.878), which fits 1.6: longer training made it weaker against heuristics but harder to exploit.
  - **`noisy-match` at 0.977** shows this human-proxy heuristic is easy to punish. How far that carries over to real people is untested.
- **For 1.7:** the probe gives a real gate. It needs about 90 s per PPO target; a search target takes about an hour unless it's run with a smaller budget or less often. Compare only at equal settings.
- **For 2.3:** build Expert on search. PPO suits the tiers below it, where a beatable hole is a feature.
- **Tests:** `training/tests/test_probe.py` (16): beats a deterministic agent, stays within the exact bound, the report's arithmetic, repeatability by seed, held-out deals, snapshot selection and restore, greedy legal bids, budget validation, the exact column, and the CLI. 108 Python tests pass.
- **Gotcha:** on tiny budgets the probe does badly (0.79 vs match-prize at 7.7k games with a 32-unit net), so tests need a realistic budget.
- **Not verified:**
  - **Search's true 13-card exploitability.** The probe only shows that 154k games found nothing. Its checks rose from 0.43 to 0.48 over the run, so a bigger budget might do better. It missed about 0.1 on 5 cards, so a true value of 0.1 or more wouldn't be surprising.
  - **Variance between seeds.** Each probe used one seed.
  - **Whether greedy is the best evaluation.** Sampled play from the learner wasn't compared.

### 4.2 Motion pass (done while the 1.6 run trains)
- **Card flip:** bid cards and each new prize now arrive *face down* and turn over.
  - The back is a `::after` overlay (the tutorial's `.card-back` stripes). It hides at the half-turn (70% of the keyframes), when the card is edge-on: `rotateY(90deg)`, then `-90deg` back to 0. So no 3-D `preserve-3d` layering is needed.
  - Bids take 0.62 s × reveal speed, inside the 750 ms flip beat; the prize takes 0.6 s.
- **Carry stack:**
  - `carriedPrizes(history)` in `table.ts` returns the prizes of the trailing tied rounds, which add up to `carriedPot` (unit test).
  - They fan out behind the current prize as small cards showing their rank (`.carry-card`, rotated about the bottom edge, newest nearest, capped at 4 steps). A newly carried card slides out from under the prize (`stack-in`).
  - During a reveal the round being revealed isn't in the stack yet.
- **Pot sweep:** the sweep now moves `.prize-stack` (the prize plus the carried cards, which gather into it) toward the winner, instead of just the prize card.
- **Score ticker:** `useTicker` in `components/motion.ts` counts from the settled score to the new one with a cubic ease-out (0.4 s delay, 0.55 s × reveal speed), and a `+N` floats up beside the winner's score.
  - It only animates during the settle beat. When the beat ends or is skipped it snaps to the value, so e2e reads of `.score-ribbon strong` see final numbers.
  - `usePrefersReducedMotion` follows the media query live.
  - Scores use `tabular-nums` so the digits don't jitter.
- **Reduced motion:** the global rule now also sets `animation-delay: 0s`. Otherwise a swept prize would wait 0.4 s and then vanish. The ticker is off, so everything lands at its end state at once (checked in a `reducedMotion: 'reduce'` screenshot).
- **Phone:** bid slots sit above the carry stack (`z-index`), and the fan is tighter (`--fan: -5deg`). Carried-card ranks are 0.72 rem and the +N is 0.8 rem, both ≥ 0.7 rem.
- **Gotcha:** writing `'\2666'` through a Python patch script produced an octal escape ("¶6"). Put literal glyphs (♦) in CSS.
- **Screenshots** at 1366×860 and 390×844 (including reduced motion). The script installs Playwright's fake clock, then `pauseAt`, so the reveal beats wait. It pauses only the CSS animations under the element being shown (`document.getAnimations()` + `currentTime`) and finishes the rest. Note that `clock.install()` alone keeps time flowing.
- **Tests:** `src/test/motion.test.tsx` (5: snap without animation, count after the delay, snap when cut short, media-query tracking, no `matchMedia`) and the `carriedPrizes` test. 34 unit tests and 8 e2e pass.

### 4.3 Sound effects (done while the 1.6 run trains)
- **`components/sound.ts`:** `playSound(name, delaySeconds)` synthesizes everything with the Web Audio API, so there are no audio files to download or license.
  - `deal`: a band-passed noise swish.
  - `flip`: a high-passed snap plus a faint click.
  - `win`: a rising E5→B5 chime.
  - `lose`: one low D4. This one isn't in the plan, but a sound only when you win felt one-sided.
  - `carry`: two triangle "chip" clinks.
  - A master gain of 0.3 keeps them quiet.
  - The `AudioContext` is created lazily on the first sound, which always follows a tap or key press (autoplay rules), and is resumed if suspended. Without Web Audio, or on any audio error, it's a no-op.
- **Setting:** `soundEffects` is in `Settings`, **off by default**. Missing or invalid values fall back to off, so `gops.player-data.v1` stays compatible.
  - The Settings dialog has a "Sound effects" switch, which replaces the old "Sound options arrive…" note. Turning it on plays the win chime as a preview, which also unlocks audio on iOS-style autoplay policies.
- **Timing** (`App.tsx`, constants next to `FLIP_MS`/`SETTLE_MS`), scaled by the reveal speed and scheduled on the audio clock:
  - the flip at 0.43 s, when the bids turn face up (70% of the 0.62 s flip);
  - at the settle: `win`/`lose` at 0.4 s, when the pot sweep starts, or `carry` at 0.2 s with the carry pulse;
  - `deal` when the next prize arrives and when a match starts.
  - With reduced motion all delays are 0, so each sound matches the instant change on screen.
- **Verified in Chromium** by wrapping `createOscillator`/`createBufferSource` in an init script and playing a round. With sound on, a won round starts flip (noise + tone, +0.43 s), then the win chime 750 ms later (+0.40 / +0.49 s), then the deal swish 1,050 ms after that. Muted rounds start nothing. No console errors.
  - Screenshots of the Settings dialog at 1366×860 and 390×844: everything fits on the phone without scrolling.
- **Tests:**
  - `src/test/sound.test.ts` (3, with a fake `AudioContext`): no-op without Web Audio, one lazy context that gets resumed, every sound scheduled after its delay, a negative delay treated as now;
  - the storage test now covers the `soundEffects` default and round trip;
  - the e2e settings flow checks the switch starts off and persists after a reload.
  - 37 unit tests and 8 e2e pass.
- **Not verified:** how the sounds actually *sound* (headless, no speakers here) and real iOS Safari. A quick listen on a phone is worth doing.

### 4.4 Share image and icons (done while the 1.6 run trains)
- **Share image:** `web/public/og.png` (2.4 MB, 1730×909) is replaced by `og.jpg` (157 KB, 1200×630, quality 0.9). It's cropped by 1 px of height to reach exactly 1200:630, so the picture isn't squeezed.
  - Nothing else referenced `og.png`.
  - No image library is installed, so Chromium did the work: a canvas `drawImage` with high-quality smoothing, then `toDataURL('image/jpeg', q)`. Playwright is already a dev dependency, so nothing new was added.
- **`index.html`:** `og:image` is now the absolute `https://lukams.github.io/GopsBot/og.jpg`, with `og:url`, `og:image:width`/`height` and `og:image:alt` added. The URL is hard-coded, so it needs updating if the site ever moves.
- **Icons:** a paper card with a `--red` diamond on `--felt`.
  - `favicon.svg` is the source, with `favicon-32.png` as the fallback.
  - `apple-touch-icon.png` is 180×180 and full-bleed, because iOS rounds the corners itself and shows transparency as black.
  - Vite adds the base path to the `href`s: a `BASE_PATH=/GopsBot/` build produced `/GopsBot/favicon.svg` and so on.
- **Tests:** a new e2e test checks that `og:image` is absolute, the image is under 300 KB, and all three icons are served. 37 unit tests and 10 e2e pass (5 tests, on desktop and phone).
- **Checked by eye:** the share image, and the icons at 16 and 32 px on light and dark tab strips and at 180 px with rounded corners.
- **Gotcha:** in Git Bash, `BASE_PATH=/GopsBot/ npx vite build` turns the value into `/Program Files/Git/GopsBot/`. Set `MSYS_NO_PATHCONV=1` for that command. CI runs on Linux and isn't affected.
- **Not verified:** a real scraper reading the live page, since that needs a push. After the next deploy, check the link in a preview tool such as opengraph.xyz. Also not checked: the icon on a real iOS home screen.

### 4.5 Contrast audit and colour-independent outcomes (done while the 1.6 run trains)
- **How it was measured:** a scratch Playwright script walked every text node on every screen, at 1366×860 and 390×844.
  - It covered home, the resume banner, the tutorial steps, settings, confirm dialogs, the table (empty, selected, carried, the phone ledger open, and win and lose settle beats), results, a load error and a forfeit.
  - The foreground is the computed colour × opacity. The background is real pixels from a screenshot with the text made transparent, so gradients count. Each style is scored on its 10th-percentile pixel, against 4.5:1 (3:1 for large text).
  - `axe-core` ran alongside as an independent check.
- **Result:** 61 of 177 text styles failed at first. Now 6 of 193 are below AA, and all are exempt: 5 are disabled controls and 1 is the decorative "G" on the tutorial card back.
- **Tokens in `styles.css`; use these for muted text from now on:**
  - `--ink-soft: #4f625a` on paper and the `#e9e2d2` panels;
  - `--felt-soft` (paper at 0.8) on felt, up to the `#245b4c` centre of its gradients;
  - `--deep-soft` (paper at 0.66) on `--felt-deep` and the ledger;
  - `--focus`, a dark ring on paper and amber on felt. The old amber ring was about 2:1 on paper.
- **Other colours:** `--red` went from `#bd493e` to `#b43f35`, so small red text passes. The bot, tie and carried text colours are lighter. The `.switch` off track is `#6f7f78`. The favicon keeps the old red, because the difference doesn't show at that size.
- **Colour alone:** the prize strip was the one real case. Sighted players got only green against red, the most common colour-blind confusion.
  - You = filled, bot = outlined, carried = dashed, and the legend swatches match.
  - Checked with Chromium's `Emulation.setEmulatedVisionDeficiency` (deuteranopia, protanopia, achromatopsia): all three stay distinct, even in greyscale.
  - The ledger already says Won/Lost/Carry in words, the round call says who took the pot, and the winning bid has a ring and a lift.
- **Bugs the audit found:**
  - On phones, the tutorial's close × was dark on the felt panel, 1.1:1 and almost invisible. It's now a solid paper circle with a two-tone focus ring, because it straddles both surfaces.
  - The hero caption ran off the felt circle, and paper text on paper disappeared. It's now centred inside the circle.
  - `.step-dots` had an `aria-label` with no role, so it's now `role="img"`.
- **Gotcha:** the bid cards' flip animation fills with `both`, so `opacity` set on the card has no effect once it ends. The losing card uses `filter: brightness(.68)` instead, and its label stays readable because the wrapper is no longer dimmed.
- **Gotcha:** `axe.run` waits on timers, so it hangs on a Playwright paused clock. Also, `clock.install()` alone doesn't stop time; use `pauseAt`.
- **Tests:** `e2e/accessibility.spec.ts` runs axe (WCAG 2 A/AA) on the tutorial, home, settings and the table, and checks that the prize strip's filled/outlined/dashed shapes and the ledger's words are there.
  - Axe can't judge text over gradients, so it's a guard against regressions. The pixel audit is the stronger check, and it was not added to the repo.
  - 37 unit tests and 14 e2e pass, and the new spec passed 24/24 with `--repeat-each=6`. It waits 500 ms before axe runs.
  - The scratch audit, which measures sooner after a change, still got 3 axe hits on the phone: two on the "10" slots and one on `.table-status`. The settled colours pass, the spec doesn't see them, and the exact cause wasn't pinned down. Look there first if the spec ever turns flaky.
- **Not verified:** real screen readers, real colour-blind players, and the non-Chromium browsers. Non-text contrast (WCAG 1.4.11) was checked only for the focus rings and the switch.

### Second review of the plan and the app (2026-12-12)
- **Checks:** all green before and after: 108 Python tests, lint, 39 unit tests (37 before), the build, and 14 e2e tests. A scripted full match against Expert at 1366×860 and 390×844 had no console errors; the bot loads in about 0.85 s locally, and again on every "Play again".
- **Bugs fixed** (`web/src/game/storage.ts`, `App.tsx`):
  - all storage writes and clears go through `storageWrite`, which swallows errors. Blocked storage used to blank the page on load, and a failed save on the last round left the player stuck on round 13 with the save deleted;
  - `startGame(resume, forfeiting)` records the forfeit only after the new match has loaded. The e2e forfeit test now aborts the manifest request and checks that the saved match and the record are unchanged;
  - "Reset local data" is disabled while a bot loads;
  - `loadPlayerData` drops malformed match records (`isMatchSummary`) instead of crashing the home screen.
- **Plan changes** (details in §2b of the plan):
  - The open tasks are reordered so strong bots reach the browser first: 2.0, 2.4, 2.5, 2.1, 2.2, 2.6, 2.3, 1.7. After those come 4.1 and Phase 5, then Phase 6.
  - 1.7 is now the release pipeline for engine tiers.
  - New tasks: 2.6 (an Expert that exploits, since search scores only 0.54 vs `noisy-match`), 2.0 (keep checkpoints that exist only on this machine), 5.4 (a way to start a match from the phone's first screen) and 5.5 ("Finish now" once a match is decided).
- **Control Center:**
  - Each task has a model (`opus`, `sonnet` or `haiku`), set in the dashboard through its local API, `PATCH http://127.0.0.1:4317/api/tasks/<id>` with `{"model": …}`. The §5 table is the record.
  - The dashboard picks a "run next" task's model from its own first ready task (file order), then runs plain `/next`. So the plan file has to list the open tasks in execution order, or a run would start one task on another's model.
  - **Gotcha:** the dashboard matches plan tasks by the full checkbox line, since `1.7`-style IDs aren't recognised as IDs (it needs a letter prefix like `P1.7`). Rewording a line creates a new dashboard task and leaves the old one open. CLAUDE.md and `/next` now say to put outcome notes on an indented `- ✅` line.
  - After this revision the stale dashboard tasks for the rewritten lines (1.7, 2.1, 2.3, 2.4, 2.5) were deleted.
- **Not verified:** real Safari/iOS (only Chromium runs here), and the live site. It's 16 commits behind, so these fixes aren't deployed yet.

### 2.0 Release candidates in git (2026-12-12)
- **What changed:**
  - `training/releases/` holds unchanged copies of the five 13-card checkpoints from 1.6: `value-deck13-i120.pt`, `ppo-deck13-u350.pt`, `ppo-deck13-u2000.pt`, `ppo-deck13-baseline-u825.pt` and `ppo-deck13-baseline-u1050.pt`.
  - `training/releases/README.md` records each file's source run, update, SHA-256, git revision (where `run.json` has one) and the league numbers.
  - `.gitignore` has `!training/releases/*.pt` after `*.pt`. `git add -n` confirms the five files and the README would be tracked.
- **Source check:** `value-deck13/best.pt` has the same weights as `checkpoints/checkpoint-0120.pt` (its `update` field is 120), so it's iteration 120 as the 1.8 and 1.6 entries say.
- **Smoke test:** a league of the five files plus the seven default heuristics, at 40 games per seat, ran from the working tree in 44 s. All five loaded.
- **Gotchas:**
  - `league` takes `--agent SPEC`, repeatable. It has no `--agents` flag.
  - `league` already includes all seven heuristics by default, so `--agent match-prize` on top of that fails with "Agent names must be unique". Use `--heuristics NAME …` to choose a subset.

### 2.4 Pure-TS MLP (2026-12-12)
- **Format:** `.gmlp` = magic `GMLP`, a uint32 header length, a JSON header (architecture, sizes, observation version, LayerNorm eps), then float32 weights in a fixed order. `training/gops_rl/mlp_format.py` writes and reads it (with a NumPy forward pass); `web/src/bot/mlp.ts` is the TS twin. Both `tanh` and `relu-layernorm` nets work, and the reader returns logits and the value, which 2.1 will need.
- **Export:** `export` now writes `<tier>-v1.gmlp` and checks the file against PyTorch on 64 observations (limit 1e-5). The manifest has `observationSize` per entry; the top-level one is gone, as is the schema's `.onnx` pattern. Metrics now say `parityMaxDifference`.
- **v1 tiers:** re-exported from `training/runs/release-v1` checkpoints. `test_mlp_format.py` compares each shipped `.gmlp` with its original ONNX model on 256 random observations (under 1e-5 for logits and values). The ONNX files, with the old manifest, moved to `training/releases/v1-onnx/` so `onnx:` agents still work.
- **Agents:** `OnnxPolicyAgent` and the new `MlpFilePolicyAgent` share a base class. The league spec `mlp:<file>` is new, and `release:<dir>` reads either kind of manifest, so the default `league` still evaluates `web/public/models` (same weights as the v1 baseline report).
- **Result:** `dist/` is 1.1 MB (was 29 MB), with no `.wasm`. `onnxruntime-web` and `public/ort/` are gone. The worker is 3.7 kB.
- **Fixture:** `contracts/fixtures/mlp-parity.json` holds two nets (tanh 24×2 on v1, LayerNorm 32×3 on v2) as base64 files plus PyTorch outputs. Python and TS both check the 1e-5 limit. The weights come from NumPy's generator so the bytes are reproducible. `write-fixtures` regenerates it.
- **Checks:** 115 Python tests, lint, 44 unit tests, build, and 14 e2e (desktop and phone) pass. The e2e match plays through the new worker.
- **Not verified:** that move choices are statistically identical to ONNX in the browser (only the logits were compared, which is stronger but not a play test); Safari.
- **Gotcha:** `tsconfig.app.json` now includes the `node` types, because the shipped-model test reads the files with `node:fs`.

### 2.5 Keep the bot loaded
- **`bot/client.ts`:** `BotClient` creates its worker lazily and keeps it, with a set of loaded model keys (url + SHA) and in-flight loads. `initialize` loads and selects a model; `preload` loads without selecting and swallows errors. Asking for a model that is loaded or loading costs nothing.
  - The worker now keeps a `Map` of verified models by URL, and `choose` carries `modelUrl`. So a preloaded tier and the active tier can't race each other.
  - Worker `error` events and 15 s `choose` timeouts discard the worker straight away: it's terminated, its state is forgotten and waiting requests fail. `choose` first calls `ensureLoaded` for the active model, so the next bid starts a fresh worker and reloads from the HTTP cache. `terminate()` has the same effect, so React StrictMode's unmount/remount is harmless.
- **`bot/catalogue.ts`:** `loadManifest` fetches the manifest once per visit with a 15 s abort timeout. A failure isn't cached.
- **`App.tsx`:** a single `BotClient` ref for the visit, and an effect on the home screen that preloads the selected tier whenever it changes. `startGame` no longer creates or terminates a client.
- **Tests:** `src/test/botClient.test.ts` (9, fake `Worker`): loads once, keeps preloaded tiers, recovers from a crash or a stuck worker, fresh worker after `terminate`, manifest caching, failure not cached, timeout. `game.spec.ts` counts `/models/` requests during "Play again" (none). 53 unit tests and 14 e2e pass.
- **Changed e2e:** the "can't load, nothing is forfeited" check in `flows.spec.ts` used to abort the manifest. Both the catalogue and Beginner are cached by then, so it now blocks `casual-v1.gmlp` and picks Casual.
- **Not verified:** a worker killed from outside the page (no error event) still waits out the 15 s timeout before being replaced. There's no browser-level test of crash recovery.
- **Gotcha:** the manifest is cached for the visit, so a deploy that changes model hashes during a long session shows an integrity error until the page reloads.

### 2.1 Depth-1 search in the browser
- **Engine (`web/src/bot/`):**
  - `search.ts`: `positionFromObservation` reads the position back out of a v1/v2 observation, so the worker API is unchanged. `payoffMatrix` builds every (own bid, rival bid, next prize) child as an observation, matching `VectorGOPSEnvironment.observe` including float32 rounding (`Math.fround`), runs them in one batch, and averages over the reveal. The last round uses the exact reward (`shapeReward`). `searchStrategy` solves the matrix, and `chooseSearchBid` samples from the result.
  - `matrixGame.ts`: `solveMatrixGame` ports `solve_matrix_game`, with the same saddle check (first index on ties), tableau and Bland's rule, so both sides pick the same equilibrium. If the simplex fails or returns something degenerate, it falls back to regret matching+ (5,000 iterations, within about 5e-3 on 13×13).
  - `mlp.ts`: `values(observations, count)` runs whole layers as 2-row × 4-output register-blocked products on float64 copies of the weights, and computes tanh as `1 − 2/(e^2x + 1)`. Each change was about 3× and 1.5× faster in V8 respectively. `forward` is unchanged.
  - **Which engine runs:** a `.gmlp` whose header has a `search` block (`reward`, `deckSize`, the 13 `openings`, `openingValues`) is played by search; any other model samples its policy head. The worker's `choice` reply now has `engine: 'policy' | 'search'`, and `App` shows it as `data-bot-engine` on `main.game-shell`.
- **Python:** `encode_gmlp(model, search=None)`, `search.opening_positions`/`opening_strategies`/`export_search_model`, and the CLI `export-search` (defaults: `training/releases/value-deck13-i120.pt` → `.gmlp`, 606 KB, parity 7e-7). Re-running it reproduces the committed file byte for byte.
- **Fixture:** `contracts/fixtures/search-parity.json` (`write-fixtures`) has 50 positions from seeded deals with random bids, a quarter of them forced ties. It covers every round (2 openings, 5 last rounds), 8 carried pots and 9 pure strategies. Each position stores the observation, the matrix, the strategy and the value. The web test decodes each observation, re-encodes it exactly, and searches without the opening table. Worst differences: **matrix 4.2e-7 and strategy 1.0e-4** (limits 1e-4 and 1e-3). The shipped openings equal the computed round-1 strategies.
- **Latency** (`node web/scripts/bench-search.mjs [model] --games 30`: esbuild bundle, Chromium, search vs a random bidder, 390 decisions):

  | Where | p50 | p95 | Max | Round 2 p95 |
  |---|---:|---:|---:|---:|
  | Worker, no throttle | 20 ms | 171 ms | 259 ms | 246 ms |
  | Main thread, no throttle | 19 ms | 163 ms | 197 ms | 186 ms |
  | Main thread, 4× throttle | 83 ms | **715 ms** | 1,067 ms | 1,020 ms |

  - **Gotcha:** DevTools' `Emulation.setCPUThrottlingRate` doesn't slow a dedicated Worker (the 4× Worker run matched 1×), so the throttled number comes from the main thread. Runs vary by about ±30% on this machine; an earlier run before the tanh change gave a throttled p95 of 1.0 s (max 1.4 s).
  - Round 1 costs nothing (table lookup). Round 2 is the worst (1,584 children), and from round 8 on a decision takes under 30 ms.
- **Tests:** `src/test/search.test.ts` (14 tests): simplex certificates on 200 random games, saddle points, matching pennies, the regret-matching fallback, malformed input, the batched pass against `forward` for both architectures and odd/even batches, the fixture, the opening table, sampling, and the last-round reward. `e2e/search.spec.ts` swaps the search model in as Expert by rewriting the manifest in the browser, plays a full match on desktop and phone, and checks `data-bot-engine="search"` every round. `game.spec.ts` checks `policy`. Python: `test_exported_search_model_carries_the_openings` and `test_search_fixture_is_up_to_date`. Cross-machine tolerances are 1e-6 for values and 1e-4 for strategies, because CI runs on Linux.
- **Totals:** 117 Python tests, lint, 67 unit tests, the build, and 16 e2e tests pass.
- **Gotcha:** a Node patch script that matched multi-line strings silently failed on a CRLF file (`bot.worker.ts`), so the worker kept sampling the value net's untrained policy head while the e2e test still passed. Only the 1–6 ms "search" latencies gave it away, and the new `data-bot-engine` check now catches it. Normalise `\r\n` before matching, or use the Edit tool.
- **For 2.3 / 1.7:** to ship search as a tier, point a manifest entry at the `.gmlp` with `observationVersion` 2 and `observationSize` 60; nothing else changes. The Python league can't yet load a search `.gmlp` (`search:` takes the `.pt`), so 1.7 needs an agent for it to evaluate the shipped file. 2.2's endgame solver will replace the last rounds of this search.
- **Not verified:** real phones (only Chromium with throttling), Safari, and the strength of the TS bot in play. The fixture shows it matches Python's search, whose league numbers are in 1.6.

### 2.2 Exact endgame solver
- **Python:**
  - `ExactSolver(..., tiebreak=0.0)` adds `tiebreak × margin / maximum` to every final reward. `ENDGAME_TIEBREAK` is 1e-3. With a tie-break the "decided game" shortcut is off, because the margin still matters. `clear()` empties the memo.
  - `ValueSearchAgent(endgame_cards=0, endgame_tiebreak=1e-3)`: once each hand holds ≤ `endgame_cards` cards, `solve` plays `ExactSolver.strategy` instead of the network search. The memo restarts after 500k matrix games.
  - Agent spec `search-endgame:<ckpt>` (5 cards, as the browser plays). `search:` is unchanged, so older reports keep their meaning.
  - `export-search --endgame-cards 5` (the default; at most 6) writes `"endgame": {"cards": 5, "tiebreak": 0.001}` into the search header. `value-deck13-i120.gmlp` was re-exported (new SHA in `training/releases/README.md`). Weights and openings are unchanged.
- **Web:** `web/src/bot/endgame.ts` (`EndgameSolver`) is a line-for-line port: same relabelling, memo keys, recursion and summation order. It takes at most 6 cards per hand, which keeps the numeric memo key under 2^53. `searchStrategy(model, position, { useOpenings, useEndgame })` uses it when the header has `endgame` and the hand is small enough; the result has `source: 'opening' | 'network' | 'endgame'`. There's one solver per model (a `WeakMap`), and it restarts after 50k games, so round 9 solves the subtree and rounds 10–13 are lookups. `shapeReward` moved to `endgame.ts`; `search.ts` re-exports it.
- **Why the tie-break:** under pure `win_loss` every bid is equally good once a game is decided, and the simplex's saddle check picks the first row, so the bot dumped its lowest card every round after clinching (and the same when losing). That would look like giving up. With 1e-3 it plays decided games for points, at a provable cost of ≤ 0.002 win/loss value (a test checks this on 4 cards).
- **Fixture:** `contracts/fixtures/endgame-parity.json` (`write-fixtures`), 45 positions from seeded random games. It covers `win_loss` with the tie-break (rounds 8–13, including two 6-card hands), plain `win_loss` (the decided shortcut), `margin` and `mixed`; 21 are decided and 30 have mixed strategies. **TS reproduces it bit for bit** (worst difference 0 for values and strategies); the test limits are 1e-9 / 1e-6.
- **Simplex bug found and fixed (both languages):** a 4×4 endgame game with two equal rows left one tableau row at round-off level. The ratio test pivoted on a 3.6e-12 entry (the tolerance was 1e-12), the right-hand side went negative, and the result was NaN strategies; once (old code) it cycled to the 1,000-pivot limit and crashed a run. Ratio-test entries must now exceed 1e-9, and negative right-hand sides count as 0. Python falls back to a new `regret_matching` port (as TS already did) instead of returning NaN or raising. The 2.1 search fixture's strategies didn't change at all. Before the fix, about 1 in 100k endgame games missed the equilibrium certificate by more than 1e-9; after it, 0 fallbacks in the 3,000-position experiment below. Regression tests use the exact matrix on both sides.
- **Strength:** a league of plain vs endgame search was stopped (it was the run that found the bug). Its first pair, and a second 4,000-game match, both had plain search at 0.512, which looked bad. So I measured it properly: 3,000 round-9 positions from plain-search self-play, each played out with the endgame bot in both seats against plain search, which cancels the position's own value:

  | From the same positions | Score | Margin per game |
  |---|---:|---:|
  | plain search vs plain search (control) | 0.496 ± 0.004 | −0.1 |
  | endgame vs plain search | **0.502 ± 0.004** | **+2.3** |

  The network's endgame was already close to equilibrium on win/loss, so the gain is small there; the margin gain is large and is what a player sees. In theory the endgame bot can't do worse than −0.002 here, so the full-game 0.512 was noise (about 2 SE). The script was a scratch file, not in the repo.
- **Latency** (`node web/scripts/bench-search.mjs --games 30`): round 9 (a fresh 5-card solve) p95 12 ms in a Worker and 85 ms on the 4× throttled main thread; rounds 10–13 about 0 ms. Overall p95 is unchanged at 129–142 ms (Worker) and 622 ms (4× main thread), since round 2 is still the worst. A fresh 6-card solve takes about 200 ms in Node, so 6 cards would fit the budget if ever wanted; the plan's 5 is kept.
- **Tests:** Python 127 (new: the tie-break on a decided position, the tie-break's exploitability bound for `win_loss` and `mixed`, zero tie-break changes nothing, whole-game endgame search unexploitable, the switch at 5 cards matching the solver, the spec and memo limit, the export header, the endgame fixture, equal rows, the regret-matching fallback). Web: lint, 78 unit tests (new `endgame.test.ts`: fixture parity and coverage, last round, the tie-break, an equilibrium certificate, input validation, memo reuse, the shipped header, network before 5 cards and endgame after, the switch off), the build, and 16 e2e (the search e2e now plays its last 5 rounds through the solver).
- **Not verified:** real phones and Safari; strength against people.
- **For 2.6:** exploitation should sit on top of the network search (rounds 2–8). In the endgame an exploiting bot can best-respond against the opponent model inside the exact tree (the solver's matrices are exact), with the same δ-safety idea. Use `search-endgame:` as the baseline, not `search:`.

### 2.6 An Expert that punishes weak play
- **New `training/gops_rl/exploit.py`.** `ExploitingSearchAgent` extends `ValueSearchAgent`. It uses the same matrices (network search in rounds 1–8, the exact 5-card endgame after) and plays a different strategy on them:
  - **Opponent model** (`OpponentModel`, `default_hypotheses`): a Bayesian mixture updated after every rival bid of the current match.
    - 81 face-value matchers: aim `a·prize + c·carry + b`, with a ∈ {0.75, 1, 1.25}, c ∈ {0, 0.5, 1}, b ∈ {−1, 0, 1} and Gaussian noise sd ∈ {0.6, 1.25, 2.5}. Each plays the legal card nearest the aim.
    - 9 rank matchers: the prize's rank among the prizes left, plus b, with noise in hand ranks.
    - Uniform play.
    - An **equilibrium player**, whose prediction is this round's equilibrium column strategy.
    - Family priors 0.45 / 0.15 / 0.1 / 0.3, plus a 2% lapse on every hypothesis.
    - `noisy-match` (a 1, c 0.5, b 0, sd 1.5) isn't a grid point. Only it was used for tuning; the other opponents in the tables were not.
  - **Restricted Nash response** (`restricted_response`): solve `(1 − p)·A + p·(A q)·1ᵀ`, where q is the model's prediction. p = 0 is the equilibrium and p = 1 the best response to the model. If q is an equilibrium of the rival, the result is an equilibrium too (tested).
  - **Risk budget** (`safety`, Ganzfried–Sandholm safe exploitation):
    - each game starts with δ₀ of win/loss value;
    - the budget grows by `x·A[:, rival bid] − v*` every round;
    - each decision takes the largest fraction of p (`EXPLOITATION_LEVELS` 1 / 0.75 / 0.5 / 0.3 / 0.15) whose worst case `v* − min_j x·A[:, j]` fits the budget.

    It can't go negative against any opponent (tested against three), so in the network's values a flawless opponent wins at most δ₀.
  - **Defaults:** `DEFAULT_EXPLOITATION` 1.0, `DEFAULT_SAFETY` 0.1. The league spec is `exploit:<ckpt>[@p[,safety]]`, with `none` for no budget; for example `exploit:training/releases/value-deck13-i120.pt` is the tuned Expert.
  - **The agent is stateful.** It infers each rival bid from the rival's hand shrinking between calls. A batch that doesn't continue the previous one (round 1, another size, a skipped round, an impossible hand change) restarts from the prior. The exact `best_response` assumes a position-only policy, so it only applies at p = 0.
- **`ExactSolver.payoff`** returns the exact endgame matrix that `strategy` solves (the old `_solve` body, factored out). `value` skips the forced last-round 1×1 game; the result is bit-identical (the endgame fixture still matches) but only about 10% faster.
- **Results** (`training/reports/exploit-deck13-sweep/README.md` has every table and the raw JSON lines):

  | Expert setting | noisy-match (≥ 0.70) | random (≥ 0.90) | search-endgame (≥ 0.50) | probe (≤ 0.55) |
  |---|---:|---:|---:|---:|
  | p = 0 (plain search-endgame) | 0.552 | 0.802 | 0.494 | 0.467 (plain search, 0.3) |
  | p = 0.5, no budget | 0.723 | 0.890 | 0.509 | 0.463 |
  | p = 0.75, no budget | 0.883 | 0.924 | 0.495 | 0.594 at u150, rising (stopped) |
  | p = 1, no budget | 0.938 | 0.912 | 0.509 | 0.898 at u50 (stopped) |
  | **p = 1, δ₀ = 0.1 (default)** | **0.751** | **0.903** | **0.509** | **0.472** (0.458–0.489) |

  - The p = 0.5 and default rows use 2,000 deals per seat (about ±0.016); the others use 500 for noisy-match and random.
  - Untuned opponents, for the default (500 deals per seat): match-prize 1.000, PPO u350 0.580, old Expert 0.707. At p = 0.75 without a budget: hoarder 0.93, aggressor 0.98, pot-aware 1.00, match-prize+1 1.00.
  - **The frontier:** a fixed p is exploitable from about 0.75 up, because the probe learns to look like a prize matcher and then punish. The budget lets p = 1 run safely, but against noisy-match it costs about 0.19 (0.938 → 0.751), because noisy-match's mistakes are small in the value net's terms and the budget grows slowly. δ₀ 0.02 / 0.05 / 0.1 gave 0.64 / 0.71 / 0.75 vs noisy-match.
  - **The equilibrium hypothesis:** dropping it changes the league scores only within noise (0.479 vs search, against 0.507 with it). Its job is safety against strong rivals, so the league can't show its worth.
- **Speed:** about 10 games/s per process, which is all search-endgame cost. Fresh 5-card endgame solves are about 70% of the time, in about 1,150 small pure-Python LPs per game. One default-budget probe of an endgame bot takes 5.5–7 h with three running at once. That's why 2.7 is added before 1.7's probe gate.
- **Tests:** `training/tests/test_exploit.py` (13 tests):
  - the payoff matrix against the strategy (two rewards);
  - restricted-response monotonicity and safety;
  - predictions as distributions;
  - the posterior reading a prize matcher and an equilibrium player;
  - exploitation gains on 5 cards, with and without the budget;
  - restarts;
  - p = 0 equal to search-endgame (and unexploitable on 4 cards);
  - the budget never negative against three opponents;
  - specs and defaults.

  140 Python tests pass.
- **Not done here (2.3):** the TS twin. The browser needs the opponent model, the restricted response, the budget, and round-1 matrices. Round 1 is a table lookup today, so ship the 13 opening matrices (13×13 each), not only the strategies. A shared fixture should pin Python and TS together.
- **Not verified:** play against real people, and whether `noisy-match` resembles them. The probe is a lower bound. Every number is from one seed.

### 2.3 Tiers by play style
- **What ships** (`web/public/models`, written by `python -m training.gops_rl export-tiers` from `training/configs/tiers-v2.json`):

  | Tier | File | Engine |
  |---|---|---|
  | Beginner | `beginner-v2.json` | persona: aims at prize + ½ carry with noise sd 4 and plays the nearest card; half the time it throws away one of its 3 highest cards instead |
  | Casual | `casual-v2.gmlp` | `ppo-deck13-baseline-u1050` at T = 1.5, mixed 60% with a sloppy persona (sd 3, waste 0.3) |
  | Skilled | `skilled-v2.gmlp` | the same PPO at T = 1, mixed 60% with a precise prize matcher (sd 0.4, no waste) |
  | Expert | `expert-v2.gmlp` | the 2.6 Expert: search + 5-card endgame + restricted Nash response under the δ₀ = 0.1 risk budget |

  The v1 files and manifest moved to `training/releases/v1-gmlp/` (`release:training/releases/v1-gmlp` still evaluates them).
- **Tier files say how to play.** A persona is a small JSON file (`gops-persona`). A policy `.gmlp` has a `play` header (`temperature`, `persona`, `personaWeight`): the distribution is (1 − m)·softmax(logits/T) + m·persona. The Expert `.gmlp` has `search.exploit` (exploitation, safety, levels, lapse, and all 92 hypotheses, so Python stays the single source) and `search.openingMatrices`, the 13 round-1 payoff matrices, so it exploits from the first bid. The manifest gains `engine`, `settings` and `tierConfig` per entry; `metrics` is optional now.
- **Python:** `training/gops_rl/tiers.py` has `Persona`, `PersonaAgent`, `TierPolicyAgent`, `load_tier` (builds the engine a file describes, rebuilding the torch net from the `.gmlp` for the Expert), and `export_tiers`. The `release:` spec uses `load_tier` for manifests with `engine` and refuses an `@temperature`. The new spec `tier:<file>` loads one file. `ExploitingSearchAgent` takes `levels`. `league --workers N` runs pairs in processes; every pair seeds its own streams, so the records equal a serial run (tested).
- **Web:** `bot/tiers.ts` (persona and policy distributions, and a normal CDF good to about 1e-15: a positive-term erf series below 2.5, a continued fraction above), `bot/exploit.ts` (`OpponentModel`, `restrictedResponse`, `ExpertEngine`) and `bot/engines.ts` (the worker builds one engine per file from its bytes). `EndgameSolver.payoff` mirrors Python's. `BotEngine` is now `persona | policy | search | exploit`. The Expert follows one match at a time and reads the rival's last bid from the hand shrinking, as in Python: a resumed match or a repeated round starts again from the prior.
- **Parity** (`contracts/fixtures/tier-parity.json`, from `write-fixtures`): 40 positions with the Beginner, Casual and Skilled distributions, and 4 whole Expert games (against match-prize, noisy-match, random and the Skilled tier) replayed round by round. Worst differences: distributions 9e-8 (float32 logits), Expert strategies 7e-7, budgets 1.6e-7. The budgets in the fixture run from 0.002 to 1.05, so exploitation and the budget check are both exercised.
- **Calibration.** The gate is read as head to head: each tier scores ≥ 0.703 (150 Elo) against the one below. That's what a player feels, and it's the stricter reading here.
  - The plan's starting table fails at the top. Expert beats plain PPO only 0.56–0.62 (u350, u825, u1050 and u2000 at T = 1; u350 at T = 1.5 and 2), so no plain PPO Skilled is 150 Elo below it.
  - Mixing a persona into Skilled lets Expert's opponent model bite. A *sloppy* persona works against Expert (0.72 at 30%), but Casual carries the same persona, so Skilled then beats Casual only 0.50–0.58. A *precise* prize matcher keeps Skilled 0.72–0.76 over Casual, and Expert's edge rises with its weight: 0.62 / 0.69 / 0.73 / 0.74 at 30 / 50 / 60 / 70% (sd 0.6); sd 0.4 at 60% gave 0.736.
  - Casual: more persona weight widens the Skilled gap but narrows the Beginner gap, so the Beginner wastes more (0.5) to make room.
  - Scratch scripts, not in the repo; 1,000 deals per seat each.
- **League** `training/reports/league-tiers-v2/` (4 tiers + 7 heuristics, 3,000 games per seat, 19 min with `--workers 12`):

  | | Beats the tier below | Head-to-head Elo | BT Elo | vs noisy-match | vs random | vs match-prize |
  |---|---:|---:|---:|---:|---:|---:|
  | Expert | 0.747 | +188 | +672 | 0.763 | 0.905 | 0.998 |
  | Skilled | 0.754 | +195 | +461 | 0.653 | 0.923 | 0.756 |
  | Casual | 0.758 | +199 | +279 | 0.296 | 0.796 | 0.320 |
  | Beginner | | | +91 | 0.120 | 0.652 | 0.143 |

  Both checks pass under either reading of "Elo" (the Bradley–Terry gaps are +188, +182 and +211).
- **Against v1** (`training/reports/league-tiers-v2-vs-v1/`, 1,000 games per seat): each new tier beats its v1 namesake: Beginner 0.63, Casual 0.68, Skilled 0.79, Expert 0.73. The new Beginner is level with v1 Casual (0.52).
- **Browser:** a 2-round check on Casual and Skilled (`policy`) and a full Expert match (`exploit`, no page errors) on desktop and phone (`e2e/tiers.spec.ts`); `game.spec.ts` now expects `persona` for Beginner, and the forfeit test blocks `casual-v2.gmlp`. Expert's slowest decision in the fixture replay was 306 ms in Node, with the league loading the CPU; its cost is the 2.1 search plus a few small LPs. `dist/` is 1.5 MB (the Expert file is 660 KB, 55 KB more than the plain search model for the opening matrices and hypotheses).
- **Copy:** the Expert blurb and the picker intro claimed "policies captured during self-play training", which is no longer true. They now say "Searches every bid and punishes your habits." and "Each level plays its own style, and each one beats the level below it in head-to-head testing." The rest of the copy is 4.1's.
- **Tests:** Python 151 (new `test_tiers.py`, 9 tests: persona = noisy-match at zero waste, validation, the mix, net rebuild, export round trip with matching openings, the `tier:` spec, the fixture is current, the shipped Expert equals `exploit:`, and every shipped file matches its manifest hash byte for byte; plus parallel-league and engine-release tests). Web: lint, 89 unit tests (new `tiers.test.ts`, 11), the build, and 22 e2e. Screenshots of the picker at 1366×860 and 390×844.
- **Gotcha (caught before commit):** `Path.write_text` on Windows writes CRLF, and the manifest hashed those bytes, but Git stores LF, so the deployed `beginner-v2.json` would have failed its integrity check. Tier files are now written with `write_bytes`, and `.gitattributes` marks `web/public/models/*.json` as `-text`. Any new text file that the browser hashes needs the same.
- **Not verified:** real phones and Safari; whether the gaps feel as big to people as to the bots (noisy-match is the only human proxy); the probe was not rerun (the Expert is 2.6's, probe 0.472). Every number is from one seed.
- **For 1.7:** `release` can reuse `export_tiers` and `league --workers`. The Expert pairs dominate a league's time (about 5 games/s per process).
- **For 4.1:** suggested personas: Beginner "throws away high cards", Casual "half sloppy, half sharp", Skilled "mirrors the prize, precisely", Expert "reads you and punishes it".

### 2.7 An affordable endgame probe (2026-12-14)
- **Result:** the default probe of the 2.6 Expert (`exploit:training/releases/value-deck13-i120.pt`, 300 updates × 512 games, seed 9182) now takes **3,786 s (63 min)** with `--workers 4`; the 2.6 run took 18,688 s (5.2 h) in one process. The score is the same: 0.4725 (0.458–0.489), with the same 1,887 wins, 2,107 losses and 6 draws, and the same six checkpoint scores. Report: `training/reports/probe-deck13-exploit-workers/`.
- **Where the time went:**

  | | Games/s |
  |---|---:|
  | Committed code, one process | 6.2–8.0 |
  | This task, one process | 11.3–13.0 |
  | This task, 4 workers (training and checks included) | about 43 |

  The one-process rows are two 256-game batches of the Expert against random, one torch thread, measured on the same day with a probe using 4 other cores. The second batch is the faster one, because the endgame memo is warm.
- **What changed (all in `training/gops_rl/`):**
  - **`solver.py`: small games in plain Python.** `solve_small_game` solves games up to 7×7 (`SMALL_GAME`) on nested lists, with the saddle check, tableau and pivots of the NumPy simplex in the same order. `solve_matrix_game` and `ExactSolver._solve` use it, and `_payoff` builds lists, not arrays. The results are bit for bit the NumPy path's (tested on 4,000 random, integer, duplicated and near-tied games).
  - **`solver.py`: reveal averages add left to right**, as the TS port does. Python's `sum()` compensates floats, which differed by an ulp now and then.
  - **`search.py`: round 1 is searched once.** There are only 13 round-1 positions (one per first prize), and round 1 was the costliest network round (13 × 13 × 12 children per game). The matrices are cached per agent, which assumes the model doesn't change.
  - **`search.py`: the endgame memo lasts a game.** `endgame_solver(fresh=…)` empties a full memo only at the first endgame round. Emptying it later made the following rounds solve their subtrees again.
  - **`search.py`: the network batch is padded to a multiple of 8 rows.** A matrix product gives the last rows of a batch whose length isn't a multiple of 4 another kernel, which rounds differently (about 1e-7). With the padding a position gets the same values in any batch, at any thread count.
  - **New `parallel.py`: `ParallelAgent`.** It splits each batch into contiguous chunks, one per worker process; each worker has its own copy of the agent (one torch thread) and returns bid probabilities. The bids are drawn in the parent from one random stream, so a parallel search bot plays exactly the serial one's bids with the same seed (tested for `search-endgame` and `exploit`, both seats, two matches in a row). The same games always go to the same worker, so the stateful Expert sees whole matches.
  - **`cli.py`: `probe --workers N`**, by default one per physical core, at most 8. Only search bots get workers (`parallel_if_worthwhile`); for the others the inter-process traffic costs more than it saves.
- **Not done, from the plan's options:** margin-only solves for decided positions, a closed form for 2×2 games, and a batched endgame across games. The target was met without them.
- **No rule changed,** so the TS port is untouched. `contracts/fixtures/search-parity.json` was refreshed because of the padding: matrices moved by at most 1.8e-7, values by 3.3e-8 and strategies by 2.1e-5 (the tolerance is 1e-3). The TS tests pass against it.
- **How the acceptance run was made:** `--workers 4`, `OMP_NUM_THREADS=4` for the training step, and below-normal priority, because other projects were using the machine. So 63 min is a throttled figure; 8 workers weren't timed.
- **Memory:** a worker peaks at about 0.75 GB (torch plus the endgame memo), so the default 8 workers need about 6 GB. A first attempt was stopped at update 150 when another job took the memory. The probe can't resume, so it started again from zero.
- **Tests:** Python 161 (10 new: the small-game solver against NumPy, left-to-right sums, values independent of the batch split at 1 and 4 threads, round 1 searched once, the memo surviving later rounds, and `test_parallel.py` with 5). Web: lint, 89 unit tests and the build. Playwright wasn't run, since no web source changed.
- **Not verified:** the time with 8 workers, and a probe of `tier:web/public/models/expert-v2.gmlp` (a test checks that it equals `exploit:`, so the result should be the same). One seed.
- **For 1.7:** the probe gate costs about an hour per Expert candidate. `league --workers` (2.3) runs pairs in processes and doesn't use `ParallelAgent`; don't combine the two without counting processes and memory.

### 1.7 Release pipeline and gates (2026-12-15)
- **`training/gops_rl/release.py`, CLI `release`** (`--config`, `--name`, `--output`, `--games`, `--workers`, `--probe-workers`, `--min-adjacent-elo`, `--max-probe-score`, `--skip-probe`, `--dry-run`):
  1. `export_tiers` writes the candidate to `training/reports/release-<name>/candidate/`.
  2. A league of the four tiers plus the seven heuristics (`load_tier`, so it plays what the browser plays).
  3. Gates: adjacent head-to-head Elo ≥ 150 (400·log10(s/(1−s)) of the head-to-head score), noisy-match score strictly rising by tier, probe score of the top tier ≤ 0.55.
  4. The probe (`tier:` spec, `ParallelAgent` workers) runs only if the league gates passed.
  5. Only if everything passes are the files copied to `--output`, the old manifest's files removed, and the manifest written with a `release` key (name, report, gate results). Otherwise exit status 1, `--output` untouched, the candidate left for inspection.
- **Caching:** league and probe results are stored in the report directory with a fingerprint (tier file hashes, games, seed, probe settings), so a rerun that changes nothing is instant.
- **The tier file is the existing `export-tiers` config** (engine persona / policy / exploit), not a new spec-string format; the plan's "agent spec" is covered by those three engines.
- **Run on `tiers-v2.json`** (3,000 games per seat, 8 league workers, 4 probe workers; league 18 min, probe 69 min): casual over beginner 0.758 (+199), skilled over casual 0.754 (+195), expert over skilled 0.747 (+188); noisy-match 0.120 / 0.296 / 0.653 / 0.763; Expert probe 0.4725 (0.458–0.489), the same as the 2.6 and 2.7 probes of the `exploit:` spec. The four tier files were byte-identical to the shipped ones; the manifest differs only in `generatedAt` and the new `release` key (the web ignores it).
- **Tests:** `test_release.py`, 8 tests (each gate refusing alone, the shipped 2.3 league passing, refusal leaving the models folder alone, install with stale-file cleanup, cache reuse, dry run, skipped probe). Python 169, web lint, 89 unit tests and build pass. Playwright wasn't rerun: no web source changed, only the manifest gained an ignored key.
- **Gotcha:** the console on Windows is cp1252, so printing the report's `≥` crashed the command after it had installed. The CLI now prints an ASCII-safe copy; the files are UTF-8.
- **Not verified:** gate thresholds against real players; one seed.

### 4.1 Tier personas (2026-12-15)
- **`web/src/game/personas.ts`** is the one source: tier, name, one-line style, picker blurb and accent colour for each tier. Pip (Beginner, "Throws away high cards"), Juno (Casual, "Half sloppy, half sharp"), Mara (Skilled, "Mirrors the prize, precisely"), Sable (Expert, "Reads you and punishes it"). The styles describe what the 2.3 engines really do, and the blurbs no longer oversell them.
- **`components/Crest.tsx`:** a round SVG badge in the accent colour with dark ink glyphs (pip, two rings, doubled diamond, eye). It's decorative (`aria-hidden`), and the name always sits beside it in text. The accents are light, so the dark ink is ≥ 4.5:1 on each (a unit test checks this).
- **Where it shows:**
  - Picker cards: crest, tier, persona name, blurb and the style line (it replaces the old "Open table / No mercy" tags). On phones the crest sits top-right, left of the selection check.
  - In-game: the header pill is crest + name + tier (the pill is `role="img"` with an aria-label, and on phones only the crest shows), and the bot zone label reads "Sable · Reads you and punishes it" instead of "SELF-PLAY BOT".
  - Results: a large crest, "Sable takes it." on a loss, and the persona line under the title. The score still says "Bot".
- **Tests:** `personas.test.ts` (3). The e2e selectors that matched the old blurbs (`/Beginner Still learning/`, `/Casual A thoughtful/`) now use the persona names (`/Beginner Pip/`, `/Casual Juno/`), and the "SELF-PLAY BOT" ready marker is `.bot-zone .rival-name`. 92 unit tests, lint, the build and 22 e2e pass. Python was not touched. Screenshots checked at 1366×860 and 390×844.
- **Gotcha:** axe flags `aria-label` on a plain span (`aria-prohibited-attr`); give it a role.
- **Not verified:** real phones and Safari. The names and crests are my choice; change them in `personas.ts` if you want others.

### 5.1 Guided first match (2026-12-15)
- **What changed:** the tutorial no longer opens by itself. `App.tsx` offers "Play a guided first match" in the hero while `!coachSeen && no matches && no saved match`. It starts a Beginner (Pip) match with `startGame(undefined, undefined, true)`, which marks `coachSeen` once the bot has loaded (so a failed load offers it again). "Choose your rival" turns into the secondary button then, and keeps its `#rival` link.
- **Coach tips:** `game/coach.ts` has one tip each for rounds 1–3 (what a round is, spend high cards on high prizes, ties carry and 46 wins). They show as an `aside.coach` ("Coach tip") above the hand, only while the player can bid. "Got it" hides the current tip, "Hide tips" ends coaching. Coaching is not saved, so a refreshed guided match resumes without tips.
- **Storage:** `coachSeen` is a new optional field in `PlayerData`; older saves read as `false`. Schema stays v1.
- **Tests:** `coach.test.ts`, a `coachSeen` check in the storage test, an e2e flow (no dialog on a first visit, guided match against Pip, tips for rounds 1–3 and gone after, the offer disappears, "How to play" still opens). The accessibility spec used to expect the popup; it now runs axe on the fresh home page, then opens the tutorial from "How to play". 93 unit tests, lint, build and 28 e2e (chromium and mobile-chromium) pass. Python untouched. Screenshots checked at 1366×860 and 390×844.
- **Not verified:** real phones and Safari; whether first-time players find the tips enough (they cover rules, not strategy).

### 5.2 Results page (2026-12-15)
- **What changed:** the results screen shows, under the score and the buttons:
  - a score chart (`ScoreChart`, an SVG with no text inside, so labels stay readable on phones; you are a solid line and the bot dashed, so it doesn't rely on colour);
  - key moments (`keyMoments` in `game/recap.ts`): the biggest pot won, the longest run of ties (with who took the pot, or "nobody"), and the "most generous bid", the round you won with the widest gap over the bot's card (gap of 3 or more; on equal gaps the smaller pot);
  - a `<details>` "Round by round" table with prize (and carried points), both bids, and the result in words.
- **Buttons:** "Try <next tier>" (after a win, below Expert), "Play again", "Rematch same deal" (`startGame` takes a `replay` option with `seed` and `tier`), and "Change difficulty", which calls `returnHome(true)`; the home screen then scrolls to `#rival` (smooth unless reduced motion). "Try <tier>" also saves that tier as the preferred one.
- **Tests:** `recap.test.ts` (6) and an e2e flow (chart, key moments, 13 recap rows, Try Casual, rematch keeps seed 42). 99 unit tests, lint, build and 30 e2e (chromium and phone) pass. Python untouched. Screenshots checked at 1366×860 and 390×844.
- **Not verified:** real phones and Safari. "Most generous bid" only looks at your wins; it doesn't judge bids that lost. The coach-style analysis of mistakes is 6.1.

### 5.5 Finish now (2026-12-15)
- **`finishNow` in `App.tsx`:** once `matchOutlook` says the match is clinched, a "Finish now · N rounds left" link-style button (`.finish-button`) shows under the bid button. It plays the player's lowest card each round against the bot's real engine (`bot.choose`, so the stateful Expert still follows the match), skips the reveals and thinking pauses, records the match, clears the saved match and opens the results. The button is hidden during a reveal and when only one card is left, and disabled while the bot is choosing. A failure keeps the state reached so far (it is saved by the normal effect) and the inline error's "Try again" retries the finish.
- **Why the winner can't change:** a clinched lead exceeds the points left, and the total is odd, so no sequence of bids flips it. The final score is the real result of those bids, not a shortcut.
- **Test:** `flows.spec.ts` seeds a saved match (seed 42, the player winning the first seven rounds, 53 points with 38 left), resumes, checks "You have clinched it" and "6 rounds left", finishes, and checks the results page, the stored record (winner `human`, same human score), the cleared saved match and the record count. 92 unit tests, lint, build and 24 e2e (chromium and phone) pass. Python untouched. Screenshots at 1366×860 and 390×844 checked.
- **Gotcha:** the first seeded bids had the bot tie on 7, which carried a pot and left the match unclinched; use bids that can't tie.
- **Not verified:** the button against the Expert in a real match, and real phones. The button is deliberately quiet (underlined text); make it louder if people miss it.

### 5.4 Start from the first screen on phones (2026-12-15)
- **What changed:** the hero gets a "Choose your rival" link (`.primary-button.hero-rival`, `href="#rival"`) under the lede, and the picker section has `id="rival"` (`web/src/App.tsx`, `web/src/styles.css`). It's shown at every size, because the link does the same job on desktop.
- **Screenshots:** 390×844 shows the link at y ≈ 478 px, above the fold, with the phone's text wrapping the "Learn the game" link onto its own line. 1366×860 shows the two side by side. Both were checked by eye after a spacing fix (the first version touched "Learn the game").
- **Tests:** a new e2e test in `flows.spec.ts`, "the first screen links to the rival picker", checks the link is in the viewport, clicks it, and checks the picker heading is in view. Web: lint, 92 unit tests, the build, and 26 e2e (chromium and mobile-chromium) pass. Python untouched.
- **Gotcha:** `.primary-button span` (margin 18 px) also applies to the link's arrow, so the link needs no extra span rule.
- **Not verified:** real phones and Safari. The plan's done-when is a screenshot, and this was checked in headless Chromium only.

### 5.3 Stats by tier (2026-12-15)
- **What changed:** the home page's record shows, under the totals:
  - a "By rival" table (Pip, Juno, Mara, Sable: played, won, lost, drawn, win rate; forfeits are noted under Lost);
  - the current streak and the best win streak;
  - the last 10 results as W/L/D letter chips, newest first, with the count of wins. Letters and dashed borders carry the meaning, not colour alone.
  The detail block only shows once there is a match. Empty records look as before.
- **Code:** `game/stats.ts` (`recordStats`, `outcomeOf`, pure, with the tier list and the form length), `components/RecordDetail.tsx`, and `App.tsx`, where the totals now come from `recordStats` too, so the existing grid can't drift from the new numbers. Storage is unchanged, and the matches stay newest first.
- **Phone fix found in screenshots:** the table's minimum width pushed the whole record column past 390 px and clipped the Wins/Losses grid. Two fixes: the phone grid is `minmax(0, 1fr)`, and the table sits in a `.tier-scroll` box with smaller cells and form chips on phones.
- **Tests:** `src/test/stats.test.ts` (6: empty record, tier split with forfeits, the current streak for each outcome, the best win streak, the last ten, outcome mapping). One e2e test in `flows.spec.ts` seeds five matches and checks the streak, the strip and the tier rows. 105 unit tests, lint, build and 32 e2e (chromium and phone) pass. Screenshots at 1366×860 and 390×844 checked by eye, after the phone fix.
- **Not verified:** real phones and Safari. The e2e run checks the text, not the layout; the layout was checked in screenshots only.

### Persona copy no longer gives away strategy (2026-12-15, not a plan task)

- **Why:** the user found that the tier lines ("Throws away high cards", "Mirrors the prize, precisely", "Reads you and punishes it") read as instructions for beating each bot.
- **Change:** `web/src/game/personas.ts` now speaks to temperament and difficulty only. Pip "Still learning the ropes", Juno "Here for a good time", Mara "Cool, steady, hard to rattle", Sable "The house champion", with matching picker sentences. The doc comment says persona copy must never hint at an engine's play. The engines are unchanged.
- **Checks:** lint, 105 unit tests, build, 32 e2e (chromium and phone) pass. Picker and in-game header checked in screenshots at 1366×860 and 390×844.

### CI: export parity check scales with the output (2026-12-15, not a plan task)

- **Failure:** the push of 1.7–5.3 failed CI in `test_export_tiers_writes_files_that_load_back_as_the_same_engines`: `ppo-deck13-u350` was 1.53e-5 off against a fixed 1e-5 bound. Its logits reach about 45, where one float32 step is 3.8e-6, and the runner's BLAS sums in another order (4 steps off; this machine 2). The weights were fine.
- **Fix:** `_export_checkpoint` now bounds the error relative to the output above 1 (`|diff| / max(1, |torch|) ≤ 1e-5`). The manifest still records the absolute maximum difference.
- **Deploy:** with the checks green, `deploy-pages` then failed three times with "No artifacts named github-pages" although the upload had succeeded (a known GitHub bug, actions/deploy-pages#458; re-running a job adds a second artifact and fails on "Multiple artifacts"). The workflow now uploads in a `build-pages` job and deploys in a separate `deploy` job, the workaround reported there.

### 6.4 Challenge links (2026-12-15)
- **What changed:**
  - `?seed=…&tier=…` opens the home screen with a banner: "Juno is waiting with a friend's deal", with "Play this deal" and "Not now". Play starts that deal against that tier, and the banner is dismissed and its query removed from the address bar once the match starts.
  - If a match is saved, Play asks first, with the usual "Start a new match?" confirmation. "Resume instead" keeps the saved match.
  - The results page has a "Challenge a friend" box: a read-only link and a "Copy link" button. If the clipboard isn't available, the text is selected instead.
- **Key files:** `web/src/game/challenge.ts` (`parseChallenge`, `challengeUrl`), `web/src/components/ChallengeShare.tsx`, `web/src/App.tsx` (`challenge` state, `requestNewGame(deal)`, `dismissChallenge`), and `styles.css`.
- **Validation:** a seed must be an integer from 0 to 2³²−1, and the tier must be one of the four ids. Anything else opens the normal home screen.
- **Choices (the plan line had no done-when, so these are mine):**
  - The banner never starts a match by itself, so a link can't silently forfeit a saved match or skip the picker.
  - A challenge doesn't change the saved default tier. "Try next tier" still does, as before.
- **Tests:** `src/test/challenge.test.ts` (4: parsing, malformed links, building, round trip). `e2e/flows.spec.ts` gained "a challenge link offers the friend's deal and plays it with the same seed", "Not now dismisses a challenge and asks before forfeiting a saved match", and a share-link check in the results test. 109 unit tests, lint, build and 36 e2e (chromium and mobile-chromium) pass. Screenshots at 1366×860 and 390×844 were checked by eye.
- **Gotcha:** the banner has no error message of its own. If loading fails after "Play this deal", the error appears in the picker below the banner, which a phone user may not scroll to. Models are preloaded, so this is rare. Put the error on the banner if it shows up.
- **Not verified:** real phones and Safari; the copy button in a real browser (the e2e tests don't press it); the link on the deployed site, which needs a push.

## Working notes for future sessions

- **Shell quirk (Bash tool on this machine):** heredocs whose body contains `''` (an empty string literal) fail with "unexpected EOF". Write multi-line patch scripts to the session scratchpad with the Write tool, then run them with `.venv/Scripts/python <script>`.
- **Dev server:**
  - Start it with `npx vite --configLoader runner --host 127.0.0.1 --port 4173 --strictPort` from `web/`, as a background task.
  - Stopping the task does **not** kill Vite's node child. Free the port with PowerShell: find the owner of port 4173 via `Get-NetTCPConnection`, check its command line contains `vite`, then `Stop-Process` it.
  - The first page load after a config change re-optimizes deps and reloads, so fetch `/src/main.tsx` once and wait a few seconds before driving the page.
- **Playwright:**
  - Only Chromium is installed. Run `--project=chromium --project=mobile-chromium`; `mobile-chromium` is an iPhone 13 viewport on Chromium.
  - The `mobile` project (WebKit) can't run locally. CI runs `chromium` and `mobile-chromium`.
  - For screenshots, write a `.cjs` script in the scratchpad and run it with `NODE_PATH=web/node_modules node script.cjs`.
  - Settings radios and switches are visually hidden inputs under their labels, so tests must click the label text.
  - Don't assert on wall-clock timing; it's flaky under parallel workers.
  - The e2e suite runs against the **production build** (`npm run build && npm run preview`), not the dev server. Vite's dev server reloads the page on its first dependency optimization, which made the first tests on a cold CI runner flaky.
- **Verification checklist before each commit:**
  - `npm run lint`, `npm test`, `npm run build` and `npx playwright test --project=chromium --project=mobile-chromium` in `web/`;
  - `.venv/Scripts/python -m pytest training/tests -q` from the repo root;
  - screenshots at 1366×860 and 390×844 for any UI change.
- Commit after every task, end the message with the `Co-Authored-By` trailer, tick the checkbox in the plan, and add an entry here.
- **Hashed text files:** anything the browser checks by SHA-256 must be written as bytes with `\n` (Python's `write_text` gives CRLF on Windows) and be `-text` in `.gitattributes`, or the deployed copy won't match its hash.
- **Background commands:** the default limit is 10 minutes. Give a long run an explicit timeout (up to 2 hours), and make it save as it goes.
- **Leagues one at a time:** two `league --workers N` runs at once crashed one of them with a torch shared-memory error ("Couldn't open shared event … error code 6"). Chain them in one background job instead (mind the 2-hour background limit), and run the unit tests after a league rather than during one.
- **Pushing deploys the public site.** Push only through `node scripts/ship.mjs`, once a task is finished ("Shipping" in `CLAUDE.md`). CI runs the checks again, then deploys.
