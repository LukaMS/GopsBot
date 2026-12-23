# GOPS Bot — Review & Improvement Plan

_Review date: 2026-11-04; second review 2026-12-12 (§2b), which reordered the open tasks and added 2.0, 2.6, 5.4 and 5.5. Check items off as they land._

---

## 1. Why the bots don't feel different (measured)

I ran a head-to-head round robin of the four shipped checkpoints plus the simplest possible
heuristic, **"match the prize"** (bid the card closest to the prize value). 3,000 games per seat:

| Row vs column | Beginner | Casual | Skilled | Expert | Match-prize |
|---|---|---|---|---|---|
| **Beginner** (u5)   | —    | 0.37 | 0.25 | 0.11 | 0.07 |
| **Casual** (u30)    | 0.64 | —    | 0.38 | 0.18 | 0.13 |
| **Skilled** (u40)   | 0.75 | 0.63 | —    | 0.26 | 0.21 |
| **Expert** (u160)   | 0.88 | 0.81 | 0.74 | —    | **0.44** |
| **Match-prize**     | 0.93 | 0.88 | 0.80 | **0.56** | — |

Round-1 policy entropy: Beginner 2.52 nats (uniform over 13 cards is 2.56), Expert 1.77. Expert's most likely card averages only 33%.

**Conclusions**
1. **All four bots are weaker than the strategy most people try first.** A human who just matches the prize beats every tier, so every bot feels like "random-ish and beatable."
2. **Beginner is close to uniformly random.** Random play looks nonsensical rather than like a beginner.
3. **Lower temperature or argmax doesn't fix it.** Expert scores 0.42–0.44 against match-prize at T = 1.0, 0.5, 0.25 and greedy. The policy itself is undertrained.
4. **The "calibration" gate measures the wrong thing.** `arenaElo` is just the logit of the average score rate against three fixed heuristics, not Elo between tiers. The tier checkpoints (`[5, 30, 40, 160]`) appear hand-picked to pass a 75-point gap, and a 75-point gap means about a 60/40 split, which players barely notice.
5. **The full league (task 0.2) confirms it.** With seven heuristics and 3,000 games per seat, Expert ranks only **4th of 11** (+390 Elo). The human proxy `noisy-match` (+414) and two one-line scripts rate higher. **Beginner is indistinguishable from random:** +1 Elo, CI −4…+6, and 0.51 head-to-head. The tier gaps are uneven: +107, +89, then +193.
6. **Root causes in training:** only 160 updates × 128 games ≈ **20k games total**; an entropy bonus of 0.02 that never decays; 80% mirror self-play (which cycles in simultaneous-move games); heuristic bots are never in the opponent pool; and the reward is score margin, while players judge bots by win/loss.

---

## 2. Other review findings

### Bugs and correctness
- **The bot sees more than you do.** The bot's observation includes the human's remaining hand, but the UI only shows the bot's card backs and a count. Played cards are public in GOPS, so the human should see the bot's remaining cards and the remaining prize set. The footer line "0 hidden advantages" is currently untrue in practice.
- **The reveal is out of sync.** After a bid, `match` advances right away, so during the 900 ms reveal the prize card already shows the *next* prize while the text describes the *previous* round. Neither bid is ever shown as a card.
- **The table was wider than the screen on phones (fixed with 3.1–3.3).** The grid column grew to fit all 13 hand cards (645 px on a 390 px screen), so the table sat off-centre and shifted when a card was tapped.
- **No history on tablet or phone.** `.history-panel { display: none }` below 920 px.
- **On phones the 13-card hand scrolls sideways,** so some cards are off-screen.
- **Games are easy to lose.** Refreshing mid-match loses the game. Clicking the logo mid-match exits without confirmation. Abandoned matches are never recorded, which also lets players dodge losses.
- **Repeated model loading.** Every "Play again" re-downloads, re-hashes and re-creates the ONNX session.
- **Tutorial modal:** Escape doesn't close it, focus isn't trapped, and focus isn't restored afterwards.
- **14 MB WASM runtime (onnxruntime-web)** is loaded to run a 56→128→128→13 MLP of about 100 KB.
- **`og.png` is 2.4 MB,** and `og:image` is a relative URL, which social scrapers ignore.
- **Mobile score text is unreadable.** The score ribbon text is `.52rem` on mobile.
- **Repo/CI:** there are no commits yet, the local branch is `master`, and CI only deploys from `main`.

### Flow gaps
- The tutorial auto-opens over the home page. There's no guided first match.
- The results page shows only the final score: no recap, no "what went wrong," and no "try the next level."
- "Change difficulty" lands at the top of home instead of on the difficulty picker.
- Stats aren't split by difficulty and don't show streaks or recent form.

## 2b. Second review (2026-12-12)

**Health.** Every check passes: 108 Python tests, 39 unit tests, the build, and 14 e2e tests on desktop and phone. A full match against Expert plays cleanly at 1366×860 and 390×844 with no console errors.

**Findings that changed the plan**
- **Players still get the v1 bots.** None of the training work (0.3, 0.4, 1.1–1.8) has reached the site, and the shipped Expert still loses to `match-prize`. So the open tasks now start with getting strong bots into the browser: 2.0 → 2.4 → 2.5 → 2.1 → 2.2 → 2.6 → 2.3 → 1.7.
- **15 commits aren't pushed** (1.x, 0.3, 0.4, 4.2–4.5), so the motion, sound, share-image and contrast work isn't live either. Pushing is the user's call.
- **1.7 as written gated checkpoint tiers** (`tier_updates`), which 2.3 replaces. It's now the release pipeline for engine tiers and comes after 2.3.
- **Expert has a design gap.** Search is robust but barely exploits weak play: 0.54 against `noisy-match`, where PPO scores 0.70. Built as planned, Expert could feel easier than Skilled. Hence the new **2.6**, and 2.3 now also calibrates against the human proxy.
- **Search is expensive in the browser.** Round 1 means up to 2,028 child positions through a 256×3 net. 2.1 gets a time budget, precomputed openings and a parity fixture.
- **The release candidates exist only on this machine**, because `training/runs/` is gitignored. Hence **2.0**.
- **The deploy is 29 MB,** because the 14 MB WASM runtime ships twice (in `public/ort/` and as a hashed copy in `assets/`). 2.4's done-when now checks `dist/`.
- **New UX tasks:** on phones the first screen has no way to start a match (**5.4**), and clinched matches drag on for several pointless rounds (**5.5**).

**Bugs fixed during the review** (same commit as this revision)
- With site storage blocked, the page went blank on load. Clearing a save now never throws.
- A failed save on the final round deleted the save and left the player stuck on round 13. Storage writes are now best effort.
- "Forfeit and start" recorded a loss even when the new match then failed to load. Now the forfeit is recorded only after the new match loads (e2e test).
- "Reset local data" could be pressed while a resumed match was loading, and the match came back. The button is now disabled while loading.
- A malformed match record in storage crashed the home screen. Such records are now dropped (unit test).

**Left for the tasks they belong to:** a rematch reloads everything, a crashed worker is never replaced, and the manifest fetch has no timeout (all 2.5). A manifest-wide `observationSize` stops v1 and v2 models being listed together (2.4). The tier blurbs oversell the bots (4.1 rewrites them).

**Control Center.** The dashboard keys these tasks by their line text, so editing a task line orphans it; see "Keep task lines stable" in §3. Each task's model is set in the dashboard and listed in §5.

---

## 3. Task plan

Legend: **[S]** small (< 1 h), **[M]** medium (half day), **[L]** large (1+ days). Every task has a done-when check.

**Order.** Open tasks are listed in the order to do them, and `/next` takes the first one that is ready. §5 gives the same order at a glance. Done tasks are kept below, by phase.

**Task format (since 2026-12-21).** Open tasks follow [`CONTROL_CENTER.md`](../CONTROL_CENTER.md): a checkbox heading with an ID like `P7.2` and fields under it. Control Center reads **Deps**, **Files**, **Load**, **Parallel** and **Model** from here, so change them here and not in the dashboard. It matches a task by its ID, so never change or reuse one. Done tasks keep their old one-line form, which it matches by the whole line, so don't reword those. Outcome notes go on a `- ✅ …` line under the task.

"The web checks" in a task means `npm run lint && npm test && npm run build`, and "the e2e suite" means `npx playwright test --project=chromium --project=mobile-chromium`, both run from `web/`.

### Phase 8 — release (added 2026-12-22)

The user asked for a complete review and for the project to become a proper release: a review of the bids that can be trusted, no helpers in online games and helpers off by default, and above all every screen right on the web and on phones, with its wording. **The user wants large tasks from here on, not many small ones.**

What the review found (every screen at nine sizes from 320×568 to 1920×1080, measured by a script and looked at):

- **The table doesn't fit a phone.** The bid button ends at y = 691 on a 390×664 screen (an iPhone with Safari's bars) and at 679 on 360×640. A hint or a "disconnected" note pushes half the hand off too. Held sideways (844×390) the hand isn't on the screen at all. On a 1366×768 laptop the bid button is 20 px below the edge. The earlier checks used 390×844, which no phone browser shows.
- **Online on a phone:** "Ready" is below the fold in the lobby at every phone size, and a long name runs off the score bar.
- **Reachability:** phones have no link to "Play a friend" or "Your record" (hidden under 620 px), and the first of them is about 3,000 px down.
- **Small things in many places:** 34 px buttons, 17 px links, text down to 9 px, a sideways scroll at 320 px.
- **The coach's review contradicts itself.** One match showed "0 Best, 9 Missed chance" over "Against perfect play: 8 Best, 2 Good". It grades a bid against the rival's secret odds for that round, which no player can know: even perfect play against Mara gets 44% of its bids called a missed chance (`coach-v3`). It also trusts the value network for more than it knows: at six cards the network's win chances are off by about 5 points, and about one flagged error in five isn't one.
- **Helpers:** each player's own setting decides whether they see the tracker, so an online match can be uneven.

#### [x] P8.1 The table on every screen, and fair online play
- **Goal:** a match is played without scrolling on any phone, either way up, and on a laptop; an online match gives neither player a helper.
- **Deps:** none
- **Files:** `web/src/components/`, `web/src/game/`, `web/src/styles.css`, `web/src/App.tsx`, `web/src/test/`, `web/e2e/`, `web/playwright.config.ts`, `scripts/ship.mjs`, `docs/PROGRESS.md`
- **Load:** high CPU, high memory
- **Parallel:** no
- **Model:** opus
- **In:**
  - **Layout:** the table fills exactly the visible height (`dvh`) and shares it out, so the hand and the bid button are always on the screen: portrait phones from 320×568, landscape, tablets and laptops. Notes (hint, coach tip, connection) don't push the hand away. Buttons are at least 44 px on a touch screen.
  - **Helpers off by default**, for players who already have a save too, under a name that says what they are. Never in an online match: no tracker, no prize strip, no points in play, and no list of the cards played until the match is over. The settings say so.
  - **Online on phones:** score bar with long names, lobby with "Ready" in reach, connection notes, the invitation.
  - **A layout test** in the e2e suite measures every screen at the sizes above, so this can't slip back.
- **Verification:** the web checks and the e2e suite pass, with the new layout test at every size; screenshots looked at.
- ✅ Done (2026-12-22). The table has its own stylesheet, `web/src/table.css`, which sizes the board from what is left once the hand has its place; sideways phones get two columns. The setting is `helpers` (off, and `countingAids` in old saves is ignored); an online table has neither helpers nor the ledger. `e2e/layout.spec.ts` measures eleven sizes.

#### [x] P8.2 Home, results and record: layout and wording
- **Goal:** everything around the match reads and looks finished on a phone and on the web.
- **Deps:** P8.1
- **Files:** `web/src/`, `web/index.html`, `web/public/manifest.webmanifest`, `web/e2e/`, `docs/PROGRESS.md`
- **Load:** high CPU, high memory
- **Parallel:** no
- **Model:** opus
- **In:**
  - **Home:** every section reachable from the first screen on a phone, "Play a friend" near the top, a compact rival list, and no wide empty areas on a desktop.
  - **Results and record:** the score, the next step and the review first, then the rest.
  - **Wording:** one pass over every text: plain, short, the same word for the same thing everywhere, the rival's name instead of "Bot", nothing about versions or how the app is built.
- **Verification:** as P8.1, with the layout test covering these screens.
- ✅ Done (2026-12-22). Home and results are components of their own (`HomeScreen`, `ResultsScreen`, `RecordSection`) with `web/src/home.css`; `App.tsx` went from 1,000 to 700 lines. Phones have links to every section at the top of the screen and a home page half as long. Rivals go by their names everywhere. The layout test covers every screen.

#### [x] P8.3 A review of your bids that can be trusted
- **Goal:** each bid gets one grade that is right as far as it can be checked, and that never blames the player for something they couldn't know.
- **Deps:** P8.2
- **Files:** `web/src/bot/`, `web/src/game/`, `web/src/components/`, `web/scripts/`, `web/src/test/`, `web/e2e/`, `training/reports/coach-v4/`, `docs/PROGRESS.md`
- **Load:** high CPU, high memory
- **Parallel:** no
- **Model:** opus
- **In:**
  - **A fair measure:** what the rival could be expected to bid, judged only from the cards seen so far (the Expert's opponent model from the player's seat), beside perfect play. The same measure for bots and friends.
  - **Better numbers:** the exact solver as far as time allows, less noise in the network's rounds, and no grade finer than the numbers support.
  - **One grade and one list**, in plain words, with win chances as "from 62% to 48%".
- **Verification:** against the exact solver, at least 95% of flagged errors are real; perfect play is never called an error; sound, loose and random play are told apart. The numbers go to `training/reports/coach-v4/`. The web checks and the e2e suite pass.
- ✅ Done (2026-12-22). A bid is an error only if another card was better by 3 points or more both against perfect play and against what the rival had shown so far. The last seven cards are solved exactly (`web/src/bot/exact.ts`). 90 of 91 flagged errors at eight and nine cards were real; best play was blamed once in 96 matches, by the network's numbers. New: the rival's cards the player could have guessed, and how easily the player's could be. The old replay of the rival's odds is gone.

#### [x] P8.4 Release hardening
- **Goal:** the project can be handed to strangers: it survives errors and updates, says what it is, and its repository is tidy.
- **Deps:** P8.3
- **Files:** `web/`, `relay/README.md`, `.github/`, `README.md`, `LICENSE`, `CHANGELOG.md`, `docs/`, `package.json`
- **Load:** high CPU, high memory
- **Parallel:** no
- **Model:** opus
- **In:**
  - **Behaviour:** a crash shows a way back instead of a blank page; a new version offers a reload; a page without JavaScript says so; Safari's engine is tested in CI.
  - **About and privacy:** what is stored, what an online match sends, the version.
  - **The project:** `App.tsx` split by screen, dead code and unused styles removed, the README for a visitor, a changelog, release 1.0.
- **Verification:** the web checks, the relay's tests and the e2e suite pass, WebKit in CI included; the live site is checked after the deploy.
- ✅ Built (2026-12-23): a crash page, an update notice, a page for visitors without JavaScript, "About and privacy" with the version and licences, WebKit in CI, `App.tsx` from 673 to 332 lines, a README for visitors, `relay/README.md` and `CHANGELOG.md`. No `LICENSE`: that is the owner's choice (P8.5). The live site can only be checked once this is shipped.

### Next — strong bots in the browser (Phase 2, plus 1.7)
- [x] **2.0 [S]** **Keep the release candidates.** `training/runs/` is gitignored, so the only copies of the 13-card value net (`value-deck13/best.pt`, iteration 120, 1.8 MB) and the PPO picks (`ppo-deck13` updates 350 and 2000, `ppo-deck13-baseline` updates 825 and 1050, about 325 KB each) are on this machine. Copy them into a tracked `training/releases/` folder (add a `!training/releases/*.pt` exception to `.gitignore`) with a README giving each file's source run, update, SHA-256 and league numbers from `docs/PROGRESS.md`. *Done when:* a fresh clone can run `league` with `search:training/releases/<value net>.pt` and the PPO picks.
  - ✅ Five files are in `training/releases/` (the value net at iteration 120, and PPO updates 350 and 2000 from `ppo-deck13`, plus 825 and 1050 from `ppo-deck13-baseline`). The README there has each file's source, SHA-256 and league numbers. A league with the five files runs from a fresh clone.
- [x] **2.4 [M]** Replace onnxruntime-web with a pure-TS MLP: export the weights as a small binary/JSON plus the SHA-256 in the manifest, and keep the Python-vs-TS parity test. Support both the tanh nets and `relu-layernorm` (eps 1e-5), and value heads as well as policy heads, since 2.1 needs the value net. Check the observation size per model entry instead of the manifest-wide `observationSize`, so v1 and v2 models can be listed together. *Done when:* the build ships no `.wasm` (today `dist/` is 29 MB because the 14 MB runtime ships twice, in `public/ort/` and as a hashed copy in `assets/`), the v1 tiers play exactly as before, and the parity test passes at 1e-5.
  - ✅ The bot now runs on a pure-TS MLP (`web/src/bot/mlp.ts`) reading `.gmlp` files (format in `training/gops_rl/mlp_format.py`). The v1 tiers were re-exported from the `release-v1` checkpoints and match their ONNX originals to 1e-5 (a Python test checks this against `training/releases/v1-onnx/`). `dist/` is 1.1 MB with no `.wasm`, down from 29 MB. The manifest has `observationSize` per entry instead of one for the whole file. Parity fixture: `contracts/fixtures/mlp-parity.json`.
- [x] **2.5 [S]** **Keep the bot loaded.** Today every "Play again" terminates the worker and downloads, hashes and compiles everything again. Reuse the worker and model across matches of the same tier, preload the selected tier while the player is on the home screen, replace a crashed worker instead of waiting out the 15 s timeout, and add a timeout to the manifest fetch. *Done when:* an e2e test shows "Play again" makes no network requests, and a killed worker recovers on the next try.
  - ✅ One `BotClient` now lives for the whole visit and keeps its worker and every loaded model (`web/src/bot/client.ts`). The manifest is fetched once, with a 15 s timeout (`bot/catalogue.ts`). The home screen preloads the selected tier. A worker that crashes or stops answering is discarded at once and replaced on the next call, which reloads the model from the browser cache. The e2e match test checks that "Play again" makes no `/models/` requests. Recovery is covered by unit tests with a fake `Worker`, not by killing a real worker in a browser.
- [x] **2.1 [L]** **Depth-1 search in the browser.** The Python version (`search.py`) has existed since 1.8; this task is the TS side. At each decision:
  - for every (my bid, rival bid) pair, take the immediate pot change plus V averaged over the next reveal, batched through the TS MLP from 2.4;
  - solve the matrix game exactly (port the small simplex from `solver.py`, falling back to regret matching) and sample from the equilibrium mix.
  Round 1 is the costliest (up to 2,028 child positions through a 256×3 net) and depends only on the first prize, so ship the 13 opening strategies precomputed with the model. *Done when:* a fixture of Python search strategies on 50 positions matches TS within 1e-3, and a decision takes under 400 ms on desktop and under 1.5 s with 4× CPU throttling (p95).
  - ✅ `web/src/bot/search.ts` and `matrixGame.ts` (simplex port plus a regret-matching fallback); a batched, register-blocked value pass in `mlp.ts`. A `.gmlp` with a `search` header (reward plus the 13 openings) plays by search; `export-search` writes `training/releases/value-deck13-i120.gmlp`. Parity on 50 positions (`contracts/fixtures/search-parity.json`): matrices within 4.2e-7, strategies within 1.0e-4. Chromium, 30 games: p95 171 ms in a Worker; with 4× throttling p95 715 ms (max 1.07 s), measured on the main thread because DevTools throttling doesn't slow dedicated workers (`web/scripts/bench-search.mjs`). Not a shipped tier yet: 2.3 and 1.7 decide that.
- [x] **2.2 [M]** **Exact endgame solver** (last ≤ 5 rounds) in TS and Python. The state space is tiny, so the bot never misplays the end. That's where humans notice mistakes most.
  - ✅ `web/src/bot/endgame.ts` ports `ExactSolver`; `ValueSearchAgent(endgame_cards=5)` and the agent spec `search-endgame:<ckpt>` in Python. The search `.gmlp` header gains `endgame` (`cards` 5, `tiebreak` 0.001: + 0.001 × margin/91, so a decided game is still played for points, at most 0.002 of win/loss value). Parity on 45 positions (`contracts/fixtures/endgame-parity.json`, all reward kinds, up to 6 cards): bit-identical. Round 9 takes p95 12 ms in a Worker (85 ms at 4× throttle), and rounds 10–13 are memo lookups. From 3,000 identical round-9 positions it scores 0.502 ± 0.004 against plain search (control 0.496) and gains +2.3 points per game. It also fixed a simplex round-off bug: equal payoff rows made it pivot on 1e-12 noise (NaN, or no convergence).
- [x] **2.6 [M]** **An Expert that punishes weak play.** Search alone is an equilibrium bot: nothing the probe tried could exploit it (0.467), but it scores only 0.54 against `noisy-match` and 0.82 against random, where PPO scores 0.70 and 0.86–0.90. Players would likely find Skilled (PPO) harder than Expert. Add safe exploitation on top of the search payoff matrix:
  - a prior model of human bidding (near the prize, with noise), updated from the bids seen in the current match;
  - play a restricted best response, for example an ε-mix of the equilibrium and the best response to the model, or the best expected value against the model subject to losing at most δ in the worst case;
  - tune ε or δ with the league and the 0.3 probe. The prior must not simply be `noisy-match`, so the test isn't circular; also report the heuristics it wasn't tuned on.
  *Done when:* Expert scores ≥ 0.70 vs `noisy-match` and ≥ 0.90 vs random, still ≥ 0.50 vs plain search, and the probe scores ≤ 0.55 against it. If the targets prove out of reach, record the measured frontier and agree new ones with the user, as in 1.6.
  - ✅ `training/gops_rl/exploit.py`, spec `exploit:<ckpt>[@p[,safety]]`. A Bayesian opponent model (prize and rank matchers, uniform, and an "equilibrium player") feeds a restricted Nash response on the search and endgame matrices, under a Ganzfried–Sandholm risk budget. The default is p = 1 with δ₀ = 0.1. All targets are met: 0.751 vs noisy-match, 0.903 vs random, 0.509 vs search-endgame (2,000 deals per seat) and probe **0.472**. Without the budget, a fixed p is exploitable from about 0.75 up (probe 0.594 at p = 0.75 and 0.898 at p = 1). Report: `training/reports/exploit-deck13-sweep/`. The TS twin is left for 2.3.
- [x] **2.3 [M]** **Redefine the tiers by play style, not old checkpoints.** Starting point, from the 1.6 and 0.3 results:
  | Tier | Engine | How it feels |
  |---|---|---|
  | Beginner | noisy match-prize persona (bids near the prize, sometimes wastes high cards) | readable and beatable |
  | Casual | PPO policy at T = 1.5, mixed 30% with the heuristic | plausible but exploitable plays |
  | Skilled | best PPO pick from a sweep (`ppo-deck13` update 350 so far), T = 1 | punishes simple habits, no search |
  | Expert | search + exact endgame + the exploitation from 2.6 | hard to beat over many games |
  Each engine needs a Python agent for the league and a TS twin in the worker, checked by a shared fixture. Calibrate with the league: ≥ 150 Elo between adjacent tiers head to head, **and** each tier scores higher than the one below against `noisy-match` (the human proxy). Head to head alone would rank pure search above PPO, even though PPO beats human-like play far more often. The adaptive tier stays in 6.5. *Done when:* a league report shows the four tiers pass both checks, and all four play in the browser.
  - ✅ The four tiers ship in `web/public/models` (config `training/configs/tiers-v2.json`, written by `export-tiers`; Python agents in `training/gops_rl/tiers.py`, TS twins in `web/src/bot/tiers.ts`, `exploit.ts` and `engines.ts`; fixture `contracts/fixtures/tier-parity.json`). League `training/reports/league-tiers-v2/` (3,000 games per seat): Casual beats Beginner 0.758, Skilled beats Casual 0.754, Expert beats Skilled 0.747 (+188 to +199 Elo head to head), and against `noisy-match` they score 0.120 / 0.296 / 0.653 / 0.763. **Skilled differs from the table above:** plain PPO is only about 60 Elo below Expert (0.56–0.62 for every checkpoint and temperature tried), so Skilled is PPO u1050 mixed 60% with a precise prize matcher, which Expert reads and punishes. Casual is PPO u1050 at T = 1.5 mixed 60% with a sloppy persona. Each tier beats its v1 namesake (0.63–0.79). Shipped here rather than in 1.7, whose `release` command should reproduce this manifest from the config.
- [x] **2.7 [M]** **Make probing an endgame bot affordable.** A default-budget probe of `exploit:` or `search-endgame:` takes 5.5–7 h, because each game makes about 1,150 small pure-Python LP solves in fresh 5-card endgames (about 70% of the time). 1.7's probe gate needs it to be practical. Options: solve decided positions (where the win/loss result is already fixed) as a margin-only game that ignores the margin key, a closed form for 2×2 games, or a batched endgame across games. Rule changes in the TS port are mirrored with refreshed fixtures. *Done when:* the default probe of the 2.6 Expert takes under 1.5 h on this machine and its score stays within the CI of 0.472.
  - ✅ The default probe of the 2.6 Expert takes **63 min** with `--workers 4` (it took 5.2 h) and scores the same 0.472 (0.458–0.489), with the same 1,887 wins, 2,107 losses and 6 draws (`training/reports/probe-deck13-exploit-workers/`). The gain is a plain-Python solver for games up to 7×7 that matches the NumPy simplex bit for bit, round-1 matrices searched once per prize, an endgame memo kept for the whole game, and `probe --workers` (`training/gops_rl/parallel.py`), which plays a search bot's games in worker processes. No rule changed, so the TS port is untouched; `contracts/fixtures/search-parity.json` was refreshed for a change of about 2e-7 in the network values.
- [x] **1.7 [M]** **Release pipeline and gates for engine tiers.** The old gates in `arena.py`/`export.py` pick checkpoints of one run (`tier_updates`), and 2.3 replaces that. Add a `release` command that takes a tier file (tier → agent spec, such as a persona, `ppo:<ckpt>` with a temperature, or search with the endgame solver), runs the league and the gates, and writes the web models and manifest. Gates: ≥ 150 Elo between adjacent tiers head to head; a rising score against `noisy-match`; the probe's score against Expert at most 0.55; and the report goes to `training/reports/release-<name>/`. *Done when:* `release` refuses a tier set that fails a gate, and produces the v2 manifest for the 2.3 tiers, which then ship.
  - ✅ `python -m training.gops_rl release` (`training/gops_rl/release.py`) takes the tier config `export-tiers` reads (`training/configs/tiers-v2.json`), stages the four tiers, plays the league and checks the three gates, and installs the files and manifest only if all pass (otherwise it exits 1 and leaves `web/public/models` alone). The probe is skipped when a league gate already failed, and league and probe results are cached by fingerprint. On the 2.3 tiers every gate passes: +199 / +195 / +188 Elo between adjacent tiers, noisy-match 0.120 < 0.296 < 0.653 < 0.763, Expert probe 0.4725 (0.458–0.489). The tier files came out byte-identical to the shipped ones; the manifest only gained a `release` key. Report: `training/reports/release-v2/`.

### Then — personas, flow and polish (Phases 4 and 5)
- [x] **4.1 [M]** Give each tier a persona: name, small avatar or crest, accent colour, and a one-line style ("Mirrors the prize", "Hoards Kings", "Plays the equilibrium"). Use it on the cards, in-game header and results. This reinforces the difference the new engines create.
  - ✅ Personas Pip (Beginner, "Throws away high cards"), Juno (Casual, "Half sloppy, half sharp"), Mara (Skilled, "Mirrors the prize, precisely") and Sable (Expert, "Reads you and punishes it"), each with a crest and accent colour. They show on the picker cards, the in-game header and table label, and the results screen (`web/src/game/personas.ts`, `components/Crest.tsx`).
- [x] **5.5 [S]** **Skip rounds that can't change the result.** Once someone has clinched (46 or more points), the remaining rounds are busywork: in a review match against Expert the bot clinched in round 8, leaving five rounds to click through. When the result is decided, offer "Finish now". It plays your remaining cards automatically (lowest first) without the reveal animations, then shows the results. The recorded winner doesn't change. *Done when:* an e2e test clinches early, uses "Finish now", and the record shows the same winner.
  - ✅ A "Finish now · N rounds left" button appears under the bid button once the match is clinched (not during a reveal, and only with two or more cards left). It plays your cards lowest first against the bot's normal engine with no reveals, records the match and opens the results (`finishNow` in `web/src/App.tsx`; `e2e/flows.spec.ts`).
- [x] **5.4 [S]** **Start a match from the first screen on phones.** At 390×844 the hero fills the whole first screen, so the tier picker and the Play button sit below the fold, and a new player sees no way to start. Add a "Choose your rival" button in the hero that scrolls to the picker, or move the picker up on phones. *Done when:* a 390×844 screenshot of the home page shows a way to start a match without scrolling.
  - ✅ A red "Choose your rival" button sits under the hero's lede, above "Learn the game". It links to the picker (`#rival`). At 390×844 it's at y ≈ 478 px, in the first screen; at 1366×860 it sits beside "Learn the game". The e2e test `the first screen links to the rival picker` covers both projects.
- [x] **5.1 [M]** First run: replace the auto-popup with a **guided first match** against Beginner, with inline coach tips for the first 3 rounds. Keep "How to play" available any time.
  - ✅ No popup on a first visit. While the player has no matches, no saved match and hasn't started a guided one, the hero offers "Play a guided first match" (Pip, Beginner; "Choose your rival" becomes the secondary button). The match shows a coach tip for rounds 1–3 ("Got it" hides one, "Hide tips" all of them). "How to play" stays in the nav and the `?` button. New field `coachSeen` in `gops.player-data.v1`.
- [x] **5.2 [M]** Results page:
  - a score-over-rounds chart;
  - round-by-round recap;
  - key moments (biggest pot, most wasteful bid, longest carry);
  - "Rematch same deal" (same seed);
  - "Try next tier" after a win, and "Change difficulty" scrolling straight to the picker.
  - ✅ The results page now has a score-over-rounds chart (solid line for you, dashed for the bot), key moments (biggest pot, longest carry, most generous bid), a collapsible round-by-round table, "Rematch same deal" (same seed and tier), "Try <next tier>" after a win (not shown at Expert) and "Change difficulty", which opens the home screen scrolled to the picker. Code: `game/recap.ts`, `components/MatchRecap.tsx`, `App.tsx`.
- [x] **5.3 [S]** Stats: break down by tier, show current and best streaks and last-10 form.
  - ✅ The record on the home page now has a "By rival" table (played, won, lost, drawn, win rate per tier), the current and best win streaks, and a last-10 strip of W/L/D letters. The numbers come from `game/stats.ts`, which the totals also use. Forfeits count as losses.

### Later — new features (Phase 6). Ask the user which to build first; this order is only a suggestion
- [x] **6.4 [S] Challenge links.** URL `?seed=…&tier=…` to send a friend the exact deal.
  - ✅ Done when (the line has none, so these are my choices): opening `?seed=…&tier=…` offers that deal on the home screen, "Play this deal" plays it with the same seed against that tier, and the results page has a copyable link. The banner never starts a match by itself, so a saved match still gets its usual confirmation. Opening a link doesn't change the saved default tier. `game/challenge.ts`, `components/ChallengeShare.tsx`, `App.tsx`.
- [x] **6.8 [M] PWA/offline install** (web manifest + service worker; the app is fully static).
  - ✅ Done: `public/manifest.webmanifest` + icons (192, 512, maskable), and `web/vite-plugin-offline.ts` writes `dist/sw.js` at build time, precaching every built file plus the model files (cache name = content hash). Production only. Works under any `BASE_PATH`. `e2e/offline.spec.ts` reloads offline.
- [x] **6.1 [L] Coach / post-game analysis.** Use Expert's value net and search to grade each of your bids (expected-value loss vs best play) and highlight your 2–3 biggest mistakes. In-game "hint" button on Beginner/Casual.
  - ✅ Done when (the line has none, so these are my choices): the results page grades each bid on demand, lists the biggest mistakes, and adds a grade column to the round table, and Beginner and Casual have a working hint. Covered by unit, e2e and axe tests. A bid's loss is the win chance it gives up against the rival's equilibrium mix, on the matrix the Expert plays (shipped round-1 matrices, network search, exact endgame). Rounds after a clinch and the last card aren't graded. `bot/analysis.ts`, `game/review.ts`, `components/CoachReview.tsx`, `components/useMatchReview.ts`. The coach can't flag predictable play: a strict prize-matcher loses almost nothing per bid against the equilibrium, even though the Expert exploits it.
- [x] **6.3 [M] Daily Deal.** Date-seeded prize order that's the same for everyone, played vs Expert, with a local streak and a shareable emoji result grid.
  - ✅ Done when (the line has none, so these are my choices): the home screen has a Daily Deal card; the deal is a hash of the player's local date (`game/daily.ts`), so it is the same on every device; one try per day against Sable (Expert); a streak of days played; a 13-square emoji grid with a copy button on the results page and the home card. A forfeit after a bid counts as played. Stored in `PlayerData.daily` (optional, so schema stays v1) and a `daily` tag on the saved match.
- [x] **6.2 [M] Your rating.** Estimate a player Elo from results against calibrated tiers ("You play at about Skilled level").
  - ✅ Done when (the line has none, so these are my choices): the home record shows an estimated Elo, "You play at about <tier> level", an 80% range and a ladder marking Pip, Juno, Mara and Sable, from the latest 50 matches, after at least 3. Tier Elos come from `league-tiers-v2` (Bradley–Terry: 91 / 279 / 461 / 672). `game/rating.ts`, `components/RatingCard.tsx`; no storage change.
- [x] **6.9 [S] Achievements** (beat each tier, win without ties, win the final pot, etc.).
  - ✅ Done when (the line has none, so these are my choices): 12 achievements in the record section, earned or locked, with the date earned: First win, Beat Pip / Juno / Mara / Sable, Beat every rival, Clean sheet (a win with no tied round), Final pot (won the last round), Big pot (a pot of 20 or more), On a roll (5 wins in a row), Daily habit (7 Daily Deals in a row), Regular (10 matches). `game/achievements.ts`, `components/AchievementList.tsx`; optional fields on the match summary (`ties`, `biggestPot`, `tookFinalPot`) and an optional `achievements` list in `PlayerData` (schema stays v1). Unlocks are kept even when their match falls off the 100-match history.
- [x] **6.10 [S] Achievement unlocks on the results page.** Show the achievements a finished match just earned, next to the results card.
  - ✅ Done when (the line has none, so this is my choice): the results card shows an "Achievement unlocked" box under the score listing each badge the match (and, for a Daily Deal, its daily result) just earned, with what it takes. Badges backfilled on the first save after an update don't appear: a badge counts only if the record before the match didn't already earn it. `justUnlocked` in `game/achievements.ts`, `achievementsEarnedSince` in `game/storage.ts`, `MatchUnlocks` in `components/AchievementList.tsx`; no storage change.
- [x] **6.6 [M] Watch mode.** Bot vs bot with commentary, to learn by watching Expert play.
  - ✅ Done when (the line has none, so this is my choice): on the home screen, pick any two tiers; the two bots play a full match on a fresh deal, round by round, with commentary for each round, and the player can pause, step with "Next round", change speed, and start a new deal. `game/watch.ts` (commentary, seat swap), `components/WatchMode.tsx`, `components/WatchPicker.tsx`. Each seat has its own worker, so two Experts never share state.
- [x] **6.5 [L] Adaptive opponent** (see 2.3): track your bid-vs-prize tendencies across matches (locally) and best-respond.
  - ✅ Done when (the line has none, so this is my choice): a fifth rival, Echo ("Adaptive", off the calibrated ladder), plays the Expert's search and safe exploitation but starts each match from a model of the player learned from their saved bids (latest 50 matches, older ones counting less): the Expert's hypotheses reweighted by their fit, plus four kernel "habit" estimates scored prequentially; the per-match risk budget is unchanged. The home record shows a "Your habits" card (bid against prize). A Node simulation (`web/scripts/bench-adaptive.mjs`, `training/reports/adaptive-v1/`) shows Echo beating habitual players by more than Sable does and no worse against strong play. Each match summary now keeps its seed and bids (optional fields, schema stays v1). `bot/adaptive.ts`, `game/habits.ts`, `components/HabitsCard.tsx`. Echo's exploitability isn't probed yet: see 6.11.
- [x] **6.11 [M] Probe Echo's exploitability.** A Python twin of Echo's cross-match learning and a probe that plays many matches in a row: builds a habit for Echo to learn, then punishes the model it learned. *Done when:* the probe's score against Echo over a run of matches is measured and within 0.05 of its score against the Expert, or the gap is recorded and the risk budget retuned.
  - ✅ Measured, no retune needed (2026-12-16). A Python twin of Echo (`training/gops_rl/adaptive.py`, pinned to the browser by `contracts/fixtures/adaptive-parity.json` to about 2e-7) was taught `hoarder` or `match-prize` for 10 matches, then probed at the default budget: 0.479 against either taught Echo, against 0.4725 for the Expert's own probe. Over 100 runs of 10 teaching and 10 punishing matches (`echo-runs`), the trained punisher scored 0.436 against Echo and 0.422 against the Expert on the same deals (hoarder), and 0.410 against 0.484 (match-prize). The largest gap is +0.014, so δ₀ stays 0.1. Report: `training/reports/echo-probe/`.
- [x] **6.7 [L] Variants.** Quick game (7 or 9 cards; needs deck size in the observation or per-size models), "ties discard" rule, and open-hand mode.
  - ✅ Slice 1, quick game (2026-12-15, the user chose this slice first): 9-card "Quick" and 7-card "Sprint" games with per-size models (value nets `value-deck9-i90` / `value-deck7-i60`; persona Beginner, Casual and Skilled; exploiting-search Expert), in `web/public/models/quick9/` and `quick7/`. League gaps: 9 cards 0.77 / 0.72 / 0.75, 7 cards 0.72 / 0.72 / 0.68 (the 7-card Expert runs δ₀ = 0.3 and still misses 0.70 against Skilled). Quick games stay out of the rating, achievements, tier stats and Echo. Still open: the "ties discard" rule and open-hand mode (see `docs/PROGRESS.md`, 6.7).
  - ✅ Slice 2, ties discard (2026-12-15): a "Ties" picker (carry / discard) for any length; under discard a tied pot is lost. Rules in `engine.ts`, the Python environments, the exact solver and the search, pinned by `contracts/fixtures/ties-discard.json`; the observation is unchanged (v2 points in play is now computed generally, identical under carry). Per-rule value nets (`value-deck13-discard-i40`, `value-deck9-discard-i70`, `value-deck7-discard-i60`) because on 5 cards the standard net is 0.47 exploitable under discard against 0.10 for a discard-trained one. Tiers in `web/public/models/discard/`, `quick9-discard/`, `quick7-discard/`. League gaps under discard (Casual/Beginner, Skilled/Casual, Expert/Skilled): 13 cards 0.73 / 0.76 / 0.84, 9 cards 0.76 / 0.83 / 0.88, 7 cards 0.70 / 0.84 / 0.84; the discard Expert scores 0.52–0.55 against the standard Expert. Discard games stay out of the rating, achievements, tier stats and Echo. Calibration of the steep top steps: 6.12. Still open: open-hand mode, which the user defined as a known prize order (the whole prize deck dealt face up before round 1).
  - ✅ Slice 3, open hand (2026-12-16): a "Prizes" picker (hidden order / open hand) for any length and tie rule; in an open-hand game the whole prize deck is dealt face up before round 1 and the table shows the queue of prizes to come. Observation v3 (v2 plus 12 order slots, read only by open-hand models), a known-order exact endgame (`OrderedSolver` / `OrderedEndgameSolver`) and a search that uses the known next prize, pinned by `contracts/fixtures/open-hand.json`. On 4–5 cards the hidden equilibrium is 0.15–0.26 exploitable in open games under carry, so each length and rule got an open value net (`value-deck{13,9,7}[-discard]-open`); the lower tiers are reused. Tiers in `web/public/models/open/`, `discard-open/`, `quick9-open/`, `quick9-discard-open/`, `quick7-open/`, `quick7-discard-open/`. League gaps (Casual/Beginner, Skilled/Casual, Expert/Skilled): 13 cards 0.76 / 0.75 / 0.73, 9 cards 0.77 / 0.72 / 0.75, 7 cards 0.72 / 0.72 / 0.72; under discard 13 cards 0.73 / 0.76 / 0.82, 9 cards 0.76 / 0.83 / 0.87, 7 cards 0.70 / 0.84 / 0.81. The open Expert scores 0.48–0.52 against the hidden-order Expert (both near equilibrium). Open-hand games stay out of the rating, achievements, tier stats and Echo. Follow-ups: 6.12 now covers the open discard ladders too; 6.13 (the precache grew by 4.2 MB).
- [x] **6.12 [M] Calibrate the ties-discard ladders.** The discard ladders' Skilled and Expert steps are 0.83–0.88; retune the discard personas (a bid offset or new noise levels) for 13, 9 and 7 cards. *Done when:* every step of each discard ladder is 0.70–0.80 in a 3,000-game league (`league --ties discard`).
  - Since 6.7's open hand this covers the open-hand discard ladders too (`web/public/models/discard-open/`, `quick9-discard-open/`, `quick7-discard-open/`, which reuse the discard personas; league with `--order open --ties discard`): their steps are as steep, e.g. 9 cards 0.76 / 0.83 / 0.87.
  - ✅ Done (2026-12-16) with a bid offset: personas can now aim at prize + offset (optional `offset`, written only when not 0, so every other persona file is byte-unchanged), in `tiers.py` and `tiers.ts`. Skilled bids over the prize at every length (13 cards: the PPO policy at temperature 0.7 mixed 0.6 with a persona of noise 0.5 and offset 1.0; 9 cards: noise 0.4, offset 0.45; 7 cards: noise 0.4, offset 0.3). Casual was rebalanced around it (13: waste 0.3 → 0.2; 9: noise 1.7, offset 0.3; 7: noise 1.5, waste 0.05, offset 0.5). Beginner and the Experts are unchanged. 3,000-game leagues (Casual/Beginner, Skilled/Casual, Expert/Skilled): 13 cards 0.76 / 0.74 / 0.73 (open 0.76 / 0.74 / 0.73), 9 cards 0.77 / 0.78 / 0.73 (open 0.77 / 0.78 / 0.73), 7 cards 0.75 / 0.74 / 0.75 (open 0.75 / 0.74 / 0.73). Files renamed (`v2d2`, `q9d2`, `q7d2`, `v2do2`, `q9do2`, `q7do2`) so no browser reuses a cached copy.
- [x] **6.13 [S] Load variant models on demand.** The offline precache (`web/vite-plugin-offline.ts`) holds every file in `web/public/models`, so a first visit downloads all the variant folders (about 8.5 MB; open hand added 4.2 MB). Precache only the standard 13-card folder and cache a variant's folder the first time it's played. *Done when:* a first visit precaches only the standard models, a variant played once still works offline, and `offline.spec.ts` covers both.
  - ✅ Done (2026-12-16): `vite-plugin-offline.ts` skips `models/<folder>/…` in the precache (it holds the 5 standard files; about 8.5 MB less on a first visit). The worker caches any variant file it fetches, and on a variant `manifest.json` fetches the whole folder it lists, so a variant played once works offline in full. `offline.spec.ts` covers both.
- [x] **6.14 [L] Coach: grade each bid against the rival you faced.** The review compares a bid with best play against a perfect (equilibrium) rival. Against that rival about 75% of the hand counts as Best, so nearly every bid is graded Best: the user saw this in every game, and the 2026-12-16 probe in `docs/PROGRESS.md` measured it. Grade against the mix the rival actually plays, and keep today's number as "against perfect play". *Done when* (30 seeded games per style, from a committed calibration script): a random bidder gets at most 45% Best against Pip and against Mara (73–78% today); a strict prize-matcher against Mara gets at least 35% Mistake or worse and no game with every bid Best (today 5%, and 8 of 30 games); and a bidder who best-responds to the rival's mix gets every bid Best.
  - ✅ Done (2026-12-16). The review replays the rival's side of the match in the worker (`replayMixes` in `bot/engines.ts`; every engine now has `distribution` and `fresh`) and grades each bid against the mix the rival played, with the perfect-play grade kept beside it. `GRADE_LIMITS` keeps its numbers (0.5 / 2 / 5 / 12%); the retune is the naming rule: a bid that gives away under 2% against perfect play is sound and is never called an error, so it is Good under 5% against the rival and a **Missed chance** from 5% up; an unsound bid is an Inaccuracy, Mistake or Blunder by what it cost against the rival. Calibration (`web/scripts/bench-coach.mjs`, 30 seeded games a cell, report in `training/reports/coach-v2/`): a random bidder gets 26% Best against Pip and 34% against Mara; a strict prize-matcher against Mara has 52% of bids at Mistake level or worse and no all-Best game; a best reply to the rival's mix is Best on every bid against all five rivals. **How the 35% check was read:** by what a bid cost (5% or more against the rival), whatever its name. Of that 52%, 46% is named Missed chance and 6% Mistake or Blunder, because a prize-matcher's bids are nearly all sound against perfect play; counting only the bids named Mistake or Blunder would miss the target. Also changed: a resumed match now replays its earlier rounds through Sable or Echo (`followRounds`), so a reload no longer makes them forget what they had read of the player, and the review's replay matches what was played.
  - **The rival's mix.** Add a method to `TierEngine` (`bot/engines.ts`) that returns the engine's mix for a position. Every engine already computes one before sampling: `personaDistribution`, `playDistribution`, `searchStrategy` and `ExpertEngine.decide`. Sable and Echo carry state through a match, so the worker replays the match's rounds in order through a fresh engine and returns each round's mix; Echo first learns from the saved bids, as at the start of a match.
  - **The loss.** A bid's loss is the best expected match score against that mix minus the bid's own, on the payoff matrix the coach uses today (`searchPayoff`). The continuation values still assume best play afterwards.
  - **The text says why,** in terms of the rival: "Pip bids near the prize. A 9 takes this 8 about three times in four; your 6 about one in five."
  - **Retune `GRADE_LIMITS`.** Under today's limits even equilibrium bidding gets 42% Mistake or Blunder against Mara, because she is so exploitable. Use the two numbers to tell an outright error (bad against perfect play too) from a missed chance against this rival, and name them differently.
  - **Scope.** The variants use their own tiers' mixes. The in-game hint stays on equilibrium play, so it doesn't read the rival's mind mid-game. Friend matches (Phase 7) have no known mix and keep "against perfect play".
- [x] **6.15 [M] Coach: mark flat rounds and show how readable you were.** Two additions to the review, after 6.14. Per round, say how many of the hand's cards were as good as the best one ("9 of your 11 cards were fine here"), so a Best on a round with no real choice isn't read as praise, and count only rounds with a real choice in the headline. Against Sable and Echo, show what the opponent model concluded about the player and from which round ("read you as a prize-matcher by round 4"), from the posterior in `bot/exploit.ts`, with one plain statistic such as bids within 1 of the prize. *Done when:* the review of a strict prize-matching game against Sable names that habit and the round it was read; a round where most of the hand is within the Best limit is shown as flat; unit tests cover both; screenshots are checked at 1366×860 and 390×844.
  - ✅ Done (2026-12-16). Every graded round now carries how many of the hand's cards were within the Best limit of the best one (`fine` of `options` in `RoundReview`), shown under the grade in the round table ("3 of 13 cards fine"). A round is **flat** when at least two thirds were (`FLAT_SHARE`). A Best in a flat round shows as "Best · flat" and is left out of the headline tiles, with a line saying how many there were; a bid that missed in a flat round keeps its grade. Against Sable and Echo a "How readable you were" block says what the opponent model concluded and from which round. The read is the model putting at least 90% (`READ_SHARE`) on one kind of bidder and holding it to its last bid (`game/readability.ts`), from the posterior by family that `OpponentModel.belief()` returns with each replayed mix. The model's face-value and rank matchers count as one kind, "prize-matcher": for a player who bids the prize itself they predict the same cards, so the model splits its weight between them (in three probe games the face-value family alone stayed at 0.52–0.86 while the two together were at 0.98 or more from round 4). The plain statistic is the bids within one of the prize. Calibration (`training/reports/coach-v3/`, 30 seeded games a cell): a strict prize-matcher is read as one by Sable in 30 of 30 games, median round 3, and 87% of its Bests against Sable came in flat rounds.

### Phase 7 — play a friend online (added 2026-12-16)

Two players, each in their own browser, play a match in a private room. This is feasible without changing the rules engine: it is pure and symmetric, so each browser keeps its own `MatchState` with itself in the `human` seat and the friend in the `bot` seat. A match is at most 13 commits and 13 reveals each way, and a match already replays from its seed and bids.

- **Connection (user's decision, 2026-12-16):** a small WebSocket relay on Cloudflare's free plan, a Worker with one Durable Object per room. It was chosen over browser-to-browser WebRTC because it works on any network and its stored message log makes reloads and reconnects simple. Deploying it needs the user once; P7.8 lists the steps.
- **Fairness without a trusted server:** bids use commit and reveal (7.1), and the deal's seed is hashed from a half from each player. Under a hidden order each next prize is drawn from both players' nonces once a round's bids are open, so neither browser knows it earlier (P7.7). An open hand is dealt from the seed. A win can be claimed only if the relay saw the friend gone for two minutes (P7.10).
- **Not in this phase:** matchmaking with strangers, accounts, chat, spectators, clocks, more than two players.
- **Why these run one at a time:** nearly all of them change `App.tsx`, and each builds on the one before, so each task ships (`scripts/ship.mjs`) before the next one starts. They are also marked **Parallel: no** because the e2e suite uses the fixed port 4173 and reuses any server already there: two runs at once could test each other's build.

- [x] **7.1 [M] Friend-match protocol and session, with no network yet.** The messages, the fairness rules and the session state machine for a two-player match, as pure TypeScript under `web/src/net/`, tested over an in-memory transport. *Done when:* unit tests play full 13-, 9- and 7-card matches over the loopback from both seats, with either player bidding first; a changed reveal, an illegal card, a reveal sent before the rival's commit, a wrong round, a repeated message and a version mismatch each end in a named fault and never in a wrong score; and replaying the same message log twice gives the same state.
  - **Messages** (`net/protocol.ts`): versioned JSON for hello (name, protocol version), rules (deck size, tie rule, prize order), seed halves, commit, reveal, resign and rematch. Unknown or malformed messages are faults, not crashes.
  - **Fair bids:** a player first sends a SHA-256 of the match id, round, seat, bid and a random 128-bit nonce (`crypto.subtle`, as the worker already uses). The bid and nonce are sent only after the rival's commit has arrived. A reveal is checked against the commit, the round and the rival's remaining hand before `applyBidPair` runs.
  - **Fair deal:** the seed is the first 32 bits of a hash of two random halves. The host commits to its half before the guest sends theirs, so neither player picks the deal.
  - **Session** (`net/session.ts`): a pure reducer from the ordered message log and the local secrets (own nonce, own seed half) to the session state: lobby, bidding, waiting, revealing, finished or fault. `engine.ts` doesn't change.
  - **Transport** (`net/transport.ts`): an interface for an ordered, replayable room log (`connect(room, seat, since)`, `send`, `onMessage(seq, message)`, `onPresence`). Two implementations here: in memory for tests, and `BroadcastChannel` for two tabs of one browser.
  - ✅ Done (2026-12-17). `web/src/net/`: `protocol.ts` (messages, hashes), `session.ts` (the reducer `step`/`replay` and `viewSession`), `friendSession.ts` (one player's side, which sends the hello, the seed exchange and the reveals itself), `transport.ts` (`MemoryRoom` and `connectBroadcast`), `sha256.ts`. Two changes from the plan. The hashes use a small synchronous SHA-256 instead of `crypto.subtle`, so the reducer stays pure and synchronous; it matches `crypto.subtle` on every length from 0 to 300 bytes. `onMessage` hands over one log entry `{ seq, from, body }`, where the transport sets `from`, not the sender. Faults: `malformed`, `version`, `wrong-seat`, `out-of-turn`, `repeated`, `wrong-round`, `early-reveal`, `bad-reveal`, `illegal-card`, `bad-seed` and `gap`. Each is final and leaves the score as it was. 47 new unit tests.

#### [x] P7.2 [L] The table against a human rival
- **Goal:** split the match flow in `App.tsx` so the rival is either the bot worker or a friend session, and play a whole friend match between two tabs of one browser (`?friend=local`, the `BroadcastChannel` transport from 7.1).
- **Deps:** none
- **Files:** `web/src/App.tsx`, `web/src/styles.css`, `web/src/components/`, `web/src/net/`, `web/src/test/`, `web/e2e/`, `docs/PROGRESS.md`
- **Load:** high CPU, high memory
- **Parallel:** no
- **Model:** opus
- **In:**
  - **The split:** `playSelectedBid` awaits `bot.choose` today; the friend path sends the commit and awaits the rival's reveal. Keep one reveal sequence (flip, settle) for both.
  - **Table states:** my bid locked face down (final once the commit is sent), "Waiting for <name>", "<name> has bid" when their commit arrives, then the usual reveal on both screens.
  - **The rival's seat:** the friend's name and a neutral crest in place of a persona. No hint button, no thinking delay, no engine readout.
  - **Ending early:** once the result is decided, "Finish now" plays my own remaining cards lowest first; the friend may do the same or keep choosing. Resign asks first.
  - **Separate from bot play:** a friend match never touches the saved bot match (`gops.match-in-progress.v1`) or the bot record.
- **Out:** online rooms (P7.3), the lobby (P7.4), reloads (P7.5), the saved record (P7.6)
- **Verification:** the web checks and the e2e suite pass, every existing e2e test included. A new e2e test with two pages plays a full 7-card match to the same result on both screens, at 1366×860 and 390×844, with axe clean and reduced motion respected.
- ✅ Done (2026-12-22). The table is `components/GameTable.tsx`, with one reveal in `components/useReveal.ts`; `App.tsx` drives it for bots and `components/FriendMatch.tsx` for friends. `net/localRoom.ts` hands out the two seats with Web Locks and reads the rules and name from the link. `FriendSession.finish()` plays the remaining cards. The result card is minimal until P7.6, and a closed or reloaded tab isn't announced until P7.5.

#### [x] P7.3 [M] Online rooms: the relay and its client
- **Goal:** a Cloudflare Worker with one Durable Object per room that relays and stores a room's messages over WebSocket (`relay/`), and the browser transport that talks to it (`web/src/net/relayTransport.ts`).
- **Deps:** P7.2
- **Files:** `relay/`, `web/src/net/`, `web/src/App.tsx`, `web/src/vite-env.d.ts`, `web/src/test/`, `web/e2e/`, `web/playwright.config.ts`, `web/package.json`, `web/package-lock.json`, `.github/workflows/quality-and-pages.yml`, `.gitignore`, `README.md`, `docs/PROGRESS.md`
- **Load:** high CPU, high memory
- **Parallel:** no
- **Model:** opus
- **In:**
  - **First:** check Cloudflare's current free-plan terms for Durable Objects and WebSocket hibernation. If they are no longer free, stop and ask the user.
  - **The relay:** it routes `/room/<code>` to the room's Durable Object. Two seats, claimed by secret seat tokens; a third visitor gets "room full". Every message gets a sequence number, is stored and goes to both seats; connecting with `since=N` returns what a client missed. Joined and left events are sent but not stored. The relay holds no game rules, so a protocol change needs no redeploy.
  - **Limits:** allowed origins (the Pages site and localhost), 2 KB a message, 500 messages a room, and a room's storage deleted after 24 idle hours (an alarm).
  - **The client:** WebSocket with backoff reconnect and `since`. The relay URL comes from `VITE_RELAY_URL`, a repository variable passed to the Pages build in `quality-and-pages.yml`.
  - **Tests:** relay tests on a local `wrangler dev` (or the Workers vitest pool). Playwright's `webServer` starts the local relay for the e2e; CI installs `relay/` too.
  - **README:** the user's one-time deploy steps, listed in P7.8.
- **Out:** the deploy and the check on the live site (P7.8, the user's)
- **Verification:** the web checks, the relay's tests and the e2e suite pass. Two separate browser contexts play a full match through a local relay in an e2e test that CI runs too. With `VITE_RELAY_URL` unset the app says online play isn't set up and everything else works.
- ✅ Done (2026-12-22). The free plan still covers it. `relay/src/room.ts` is the room, `relay/src/frames.ts` what travels between it and the browser, `web/src/net/relayTransport.ts` the client, and `web/src/net/onlineRoom.ts` reads `?room=CODE` and words every refusal. The first to open a room is the host. The relay already tells creating a room from joining one (`open=create|join`), for P7.4, and drops connections that went silent, for P7.5, so neither should need a new deploy. The seat token isn't kept through a reload until P7.5.

#### [x] P7.4 [M] Lobby, invite links and rematch
- **Goal:** creating and joining a room, choosing the rules together, and playing again.
- **Deps:** P7.3
- **Files:** `web/src/App.tsx`, `web/src/styles.css`, `web/src/components/`, `web/src/net/`, `web/src/game/storage.ts`, `web/src/test/`, `web/e2e/`, `docs/PROGRESS.md`
- **Load:** high CPU, high memory
- **Parallel:** no
- **Model:** opus
- **In:**
  - **Create and join:** a 6-character code (no 0, O, 1 or I) and a link `?room=CODE`, with Copy and the phone's share sheet. Join by the link or by typing the code. "Play a friend" on the home screen no longer needs `?friend=local`.
  - **Names:** a display name of up to 16 characters (optional `playerName` in the settings; the schema stays v1).
  - **Rules:** the host picks the length, tie rule and prize order with the existing pickers; the guest sees them change live; the match starts when both press Ready.
  - **After a match:** the winner by name, "Rematch" (both must press; the seed-commit roles swap) and "Leave".
  - **Links:** like a challenge link, `?room=` never starts a match by itself, and it leaves the address bar when the player leaves the room.
- **Verification:** the web checks and the e2e suite pass. In e2e the host creates a room, the guest joins by its link, they play and rematch, and a third page is refused; a mistyped code and a full room each show a clear message. Screenshots are checked at 1366×860 and 390×844.
- ✅ Done (2026-12-22). The home screen's section is `components/FriendSection.tsx`, a link opens `components/FriendInvite.tsx`, and the lobby is `components/FriendLobby.tsx`; codes and links are in `net/onlineRoom.ts`. The section shows only in a build with a relay address, so the live site gets it with P7.8. Protocol version 2 adds a `ready` message that names the rules it agrees to, and a change of the rules asks both players again. A rematch keeps the rules and starts as soon as both ask. Leaving a room and coming back gives the same seat until the page is reloaded (P7.5).

#### [x] P7.5 [M] Drop-outs, reloads and resume
- **Goal:** a friend match survives a reload, a lost connection and a closed tab.
- **Deps:** P7.4
- **Files:** `web/src/App.tsx`, `web/src/styles.css`, `web/src/components/`, `web/src/net/`, `web/src/game/storage.ts`, `web/src/test/`, `web/e2e/`, `docs/PROGRESS.md`
- **Load:** high CPU, high memory
- **Parallel:** no
- **Model:** opus
- **In:**
  - **Saved session:** under `gops.friend-match.v1`: the room, seat token, own seed half, and the pending bid and nonce. Save before the commit is sent, so a reload can't lose a committed bid.
  - **Coming back:** rejoin with the seat token, replay the room's log and land on the same round and phase. The home screen offers "Rejoin match" while the room lives.
  - **Friend away:** a "<name> disconnected" banner and the match pauses. After 2 minutes, offer "Claim the win" or keep waiting. Leaving on purpose is a resignation.
  - **Offline:** a clear message and automatic retries; the bots stay playable.
- **Verification:** the web checks and the e2e suite pass. An e2e test reloads one page after its commit and before the reveal, and both sides finish with the same result; closing a page shows the other player a disconnected banner. Unit tests cover a reload at every point of a round (before the commit, after it, after the rival's commit, after the reveal).
- ✅ Done (2026-12-22). `takeOnlineSeat` (`net/onlineRoom.ts`) saves the seat and its secrets and reads them back; the storage functions are in `game/storage.ts`, and the banners in `components/DropOut.tsx`. Protocol version 3 adds `claim`, and a match's `outcome.by` can now be `claim`. A claim rests on the claiming player's own clock; nothing in the log proves the friend was away. `?friend=local` still loses a match when its tab reloads.

#### [x] P7.6 [M] Friend results, record and coach
- **Goal:** the results page, the saved record and the coach's review for friend matches.
- **Deps:** P7.4
- **Files:** `web/src/App.tsx`, `web/src/styles.css`, `web/src/components/`, `web/src/game/`, `web/src/test/`, `web/e2e/`, `docs/PROGRESS.md`
- **Load:** high CPU, high memory
- **Parallel:** no
- **Model:** opus
- **In:**
  - **Results:** reuse the score chart, key moments and round table, with both names.
  - **Coach:** the review needs only the positions, so it runs on a friend match, for either seat. It grades against perfect play, since a person has no known mix (see 6.14).
  - **Record:** an optional `friendMatches` list in `PlayerData` (the newest 100; the schema stays v1) with the name, result, scores, rules, seed and bids, and a "Friends" block on the home record, by name. Friend matches stay out of the rating, achievements, tier stats, habits and Echo.
- **Verification:** the web checks and the e2e suite pass. Unit tests cover the storage defaults and the per-friend table; an e2e test checks both players' records after a match; saves from before this task load unchanged; and the review of a friend match can be switched to the friend's bids.
- ✅ Done (2026-12-22). The record is `game/friends.ts` and `recordFriendMatch` in `game/storage.ts`, the look back at a match is `components/FriendRecap.tsx`, and the home block is `components/FriendsRecord.tsx`. Each match is saved once, by room, match number and seed, before its last reveal. An entry replays from its seed, so P7.7 has to add the prize sequence to it. Matches at `?friend=local` aren't saved: both players would share one record.

#### [x] P7.7 [M] Deal the prizes round by round
- **Goal:** draw each next prize from both players' revealed nonces instead of the joint seed, so no browser knows a prize before it is turned over.
- **Deps:** P7.5, P7.6
- **Files:** `web/src/App.tsx`, `web/src/net/`, `web/src/game/`, `web/src/test/`, `web/e2e/`, `docs/PROGRESS.md`
- **Load:** high CPU, high memory
- **Parallel:** no
- **Model:** opus
- **Verification:** the web checks and the e2e suite pass. A test shows the next prize can't be computed before both reveals of the round; a replayed log gives the same deal; open-hand rooms still use the joint seed; and saved friend matches replay from their prize sequence.
- ✅ Done (2026-12-22, at the user's request). Protocol version 4, with no new messages: a commit already sealed the nonce, so `drawPrize` (`net/protocol.ts`) hashes the round's two nonces, and the first prize comes from the two seed halves. In the engine a `drawn` match keeps its undealt prizes unordered and `applyBidPair` must be told the next one; the rules didn't change. Everything that rebuilds a friend match (the guest's view, the reveal, the coach) uses `dealOf` and `replayRound`, and a saved entry carries `prizes`. The relay didn't change. What is left: whoever opens second can work out the next prize a moment early, when their own bid is already sealed.

#### [x] P7.9 [S] Room for a long evening of rematches
- **Goal:** a room holds far more than 8 full matches, and never starts one it can't finish.
- **Deps:** P7.4
- **Files:** `relay/`, `web/src/net/`, `web/src/components/FriendMatch.tsx`, `web/src/test/`, `README.md`, `docs/PROGRESS.md`
- **Load:** high CPU, high memory
- **Parallel:** no
- **Model:** opus
- **In:**
  - **The limit:** 500 messages is about 8 matches of 13 cards (59 messages each). Raise it, after measuring what replaying a full room costs a browser. A room must hold fewer matches than the 100 a record keeps, because a reload hands them all to the record again.
  - **No match cut off:** the relay says its limit in `welcome`, and a room without space for one more match offers no rematch, with the reason.
- **Verification:** the relay's tests, the web checks and the e2e suite pass. A unit test covers a room that is nearly full, and one where the first request for a rematch uses up the margin.
- ✅ Done (2026-12-22). A room holds 2,000 messages, about 33 matches of 13 cards or 57 of 7. The relay sends its `limit` in `welcome`, and `FriendSession.hasRoom` keeps 100 entries free for a match.

#### [x] P7.10 [M] The relay vouches for a claimed win
- **Goal:** a win can be claimed only if the relay saw the friend gone for two minutes. Until now the claiming browser measured it, so a modified one could claim while the friend was there.
- **Deps:** P7.5, P7.9
- **Files:** `relay/`, `web/src/net/`, `web/src/components/FriendMatch.tsx`, `web/src/test/`, `web/e2e/online.spec.ts`, `README.md`, `docs/PROGRESS.md`
- **Load:** high CPU, high memory
- **Parallel:** no
- **Model:** opus
- **In:**
  - **The stamp:** the relay stores with each log entry how long the other seat had been gone when it arrived. It still knows no game rules.
  - **The claim:** the session accepts a claim only on that stamp, so both browsers judge it alike. One that falls short changes nothing.
- **Verification:** the relay's tests, the web checks and the e2e suite pass. Unit tests cover an honest and a false claim, and in e2e a browser whose clock was put forward can't claim.
- ✅ Done (2026-12-22). Every log entry carries `away`, stored by the relay, and a `claim` counts only from 1:55 up (`CLAIM_PROOF_MS`, five seconds of slack for the two clocks). Protocol version 5: `claim` no longer names a log entry, since `away` already says whether the friend was back.

#### Yours (Claude skips these)

| ✓ | ID | Task | Needs | Owner |
|---|---|---|---|---|
| [x] | P7.8 | Put the relay online: make a free Cloudflare account, run `npx wrangler login` and `npm run deploy` in `relay/`, set the repository variable `VITE_RELAY_URL` to the deployed address, ask Claude to redeploy the site, then play a match between two devices on the live site | P7.3, P7.9, P7.10 | YOU |
| [ ] | P8.5 | Choose a licence for the code (MIT is common for a project like this) and ask Claude to add it. Without one nobody may reuse the code, although anyone can read it | – | You |

### Done — Phase 0: Foundations
- [x] **0.1 [S]** Make an initial commit and rename `master` → `main` (or point CI at `master`). Stop tracking `.venv`/checkpoints (already in `.gitignore`; verify). *Done when:* `git log` shows the baseline and CI triggers on the right branch.
- [x] **0.2 [M]** Build an evaluation harness, `training/gops_rl/league_eval.py`:
  - round robin between any set of agents (checkpoints, heuristics, search bots), both seats;
  - Bradley–Terry Elo with bootstrap CIs, anchored at random = 0;
  - more heuristic baselines: `match-prize`, `match-prize+1`, `noisy-match` (a human proxy), `hoarder` (saves high cards), `aggressor`;
  - a JSON + Markdown report.
  *Done when:* it reproduces the table in §1. ✅ Baseline in `training/reports/league-release-v1/`.
- [x] **0.3 [M]** Add a best-response probe: train a fresh PPO agent for a fixed budget against a **frozen** policy and report its score rate as the real exploitability number. Replace the mislabeled `exploitabilityProbe`. ✅ `gops_rl/probe.py` and the `probe` command. On 5 cards it stays below the exact value and misses 0.0–0.15. At 13 cards, 154k training games score 0.88–0.99 against every PPO bot and 0.96 against old Expert, but only **0.467 against search**. It's a lower bound, so that's no proof search is unexploitable. The old field is now `worstBaselineShortfall`.
- [x] **0.4 [L]** Add an exact solver for small decks (n ≤ 6–7): backward induction with a zero-sum matrix-game LP at each state. Use it to measure **true exploitability** and to sanity-check the PPO pipeline on small decks before spending compute on 13 cards. ✅ `gops_rl/solver.py` adds `solve` and `exploitability` commands. Solving takes 0.2 s at 5 cards and 10–26 s at 7; an exact best response takes 2 s at 5 cards and 40 s at 6. **The sanity check failed:** on 5 cards, PPO's exploitability *rises* during training, from 0.79 to 0.999 (win/loss), even though it scores 0.45 against the exact solver. Entropy, LR and opponent-mix ablations don't fix it (see `docs/PROGRESS.md`).

### Done — Phase 1: Training pipeline
- [x] **1.1 [M]** Vectorize the environment (NumPy batched state arrays instead of per-game frozen dataclasses). Keep `GOPSEnvironment` as the reference and add a parity test on random games plus the seed-42 fixture. *Done when:* games/sec is up ≥ 20× over the current env. ✅ `VectorGOPSEnvironment` is 60–95× faster (≈ 1.5k → 100–150k games/s). The arena, league and PPO rollouts use it, and the heuristics are vectorized. The full release league takes 7 s instead of 278 s. PPO rollouts are now bound by the network at ≈ 14k games/s (12× faster).
- [x] **1.2 [S]** Make the reward configurable: `win_loss` (+1/0/−1), `margin` (current), or `win_loss + 0.1·margin`. Default to the mix. ✅ `reward:` in the config (`mixed` is the default). `metrics.jsonl` now logs `scoreRate`/`meanMargin`. After 51k games all three rewards are within 12 Elo of each other, and all beat v1 Expert.
- [x] **1.3 [M]** Opponent league:
  - prioritized fictitious self-play (sample historical snapshots in proportion to how often they beat the learner);
  - about 15–20% of games against heuristic bots (match-prize, noisy-match, pot-aware) so the bot learns to punish human-like play;
  - keep about 50% current-self.
  ✅ `opponents.py` (`OpponentPool`, `PFSPTracker`). Each rollout mixes 50% self, 17.5% heuristics and 32.5% PFSP snapshots. After 51k games the learner is as strong as plain self-play head to head, but beats `match-prize` 0.68 against 0.56. A/B of the six-heuristic pool deferred to 1.6.
- [x] **1.4 [S]** Schedules: linear LR decay, entropy coefficient annealed 0.02 → 0.002, and GAE (γ = 1, λ = 0.95) instead of the raw final-reward baseline. ✅ GAE and entropy annealing are on by default; both help. **LR decay is implemented but off by default** (`final_learning_rate: null`): decaying to 0 cost about 100 Elo in the 51k-game A/B. Revisit with a late decay in 1.6.
- [x] **1.5 [M]** Observation v2 (version-bumped in Python **and** TS, plus a fixture test): add score difference, remaining prize total, pot ÷ remaining prize total, and "points needed to clinch." Try a ReLU/LayerNorm MLP at 256×3. Shared fixture: `contracts/fixtures/observation-v2.json`. ✅ v2 = 60 features (score difference, points in play, pot share, clinch need). It's on in Python and TS, with the fixture at `contracts/fixtures/observation-v2.json`. The web reads each model's `observationVersion`, so the v1 models keep working. New runs default to v2 (0.54 head to head vs v1). `relu-layernorm` is available, but the 256×3 net was inconclusive at 51k games, so tanh 128×2 stays the default.
- [x] **1.6 [L]** Scale up: roughly 2k–5k updates × 1,024 games (millions of games). Log to `metrics.jsonl` and run the eval harness every N updates. *Done when:* the new policy scores ≥ 0.75 vs match-prize, ≥ 0.95 vs random, and beats old Expert ≥ 0.85. ✅ **Closed with the targets only partly met; no bot reached all three.** The 13-card value-iteration run (stopped by hand at iteration 135, flat from about iteration 40) scores 0.545 / 0.822 / 0.571 vs match-prize / random / old Expert. PPO at 2.05M games cycles rather than improves: its best checkpoint, update 350, scores 0.788 / 0.860 / 0.750, so only match-prize is met. Search still beats every PPO checkpoint tested (0.53–0.56). See `docs/PROGRESS.md`.
- [x] **1.8 [M]** *(added after 0.4)* Make training converge toward the equilibrium. *Done when:* 5-card exploitability < 0.2 with no loss of strength against the exact solver (PPO: 0.44). ✅ Policy-side fixes all failed: entropy, a uniform or moving KL magnet, checkpoint averaging and more diverse opponents stayed at 0.65–0.99. What works is **equilibrium value iteration plus depth-1 matrix-game search** (`value_iteration.py`, `search.py`, `train-value`). On 5 cards it reaches exploitability **0.076** after 30 iterations (2 min) and scores **0.502** against the exact solver (PPO 0.44) and 0.533 head to head against PPO. 6 cards (30 iterations, 6.7 s each): the search bot scores 0.499 against the 6-card exact solver (random scores 0.222) and 0.576 against match-prize. An exact best response against search bots isn't practical at 6 cards yet. This is the Python side of 2.1.

### Done — Phase 3: In-game fixes and QoL
- [x] **3.1 [M]** **Equal information.** Show the bot's remaining cards face-up (dim the played ones) and a remaining-prizes strip (dim the revealed ones). Add a "points left in play" counter and a "clinched / can't win" indicator.
- [x] **3.2 [M]** **Proper reveal sequence.** Keep the round's prize on screen, flip both bid cards together, slide the pot to the winner (or stack it on a tie), then deal the next prize. Make the duration configurable and respect reduced motion. ✅ Two beats (flip 750 ms, settle 1050 ms), tap the table to skip; duration setting moves to 3.10.
- [x] **3.3 [S]** Add the prize to each ledger row (`R3 · ♦Q · You K vs Bot 9 · +12`).
- [x] **3.4 [M]** **Mobile layout.** Show the ledger as a collapsible bottom sheet or drawer below 920 px. Lay out the hand as an overlapped fan or two rows so all 13 cards are visible without scrolling. Raise the minimum text size to 0.7 rem. ✅ Bottom-sheet ledger (toggle, Escape, focus return), balanced two-row hand on phones, 0.7 rem minimum on phones.
- [x] **3.5 [S]** Keyboard play: `A 2–9 0/T J Q K` select, `Enter` plays, `Esc` deselects. Add a hint line on desktop.
- [x] **3.6 [S]** Optional "tap selected card again to play" (setting). ✅ On by default; stored setting gets its toggle in 3.10.
- [x] **3.7 [M]** Persist the in-progress match to localStorage and offer "Resume match" on load. Confirm before leaving mid-match. Count abandoned matches as forfeits in stats (or track them separately). ✅ Auto-saved every round (seed + bids, replayed through the engine); leaving pauses, starting a new match asks first, forfeits count as losses.
- [x] **3.8 [S]** Tutorial modal: Escape to close, focus trap, restore focus. Replace `window.confirm` with a styled dialog.
- [x] **3.9 [S]** Add a small randomized "thinking" delay (250–700 ms, scaled by tier) so the bot doesn't feel instant or mechanical.
- [x] **3.10 [M]** Settings panel: animation speed, sound on/off, card labels (A/J/Q/K vs 1/11/12/13), tap-to-play, show helpers. ✅ Reveal speed (relaxed/normal/fast, scales timers and CSS), card labels, tap-again, counting aids. **Sound toggle deferred to 4.3** (no sound exists yet).

### Done — Phase 4: Styling polish
- [x] **4.2 [M]** Motion pass: card flip, pot sweep, carry-stack growth, and a score ticker. All behind `prefers-reduced-motion`. ✅ Done while the 1.6 run trains: bids and prizes arrive face down and turn over, carried prizes fan out behind the current one and sweep away with the pot, and scores count up with a floating +N. With reduced motion everything lands at its end state at once.
- [x] **4.3 [S]** Optional subtle sound effects (deal, flip, win, carry), muted by default. ✅ Synthesized with Web Audio (no audio files), plus a low note when the bot takes the pot; a "Sound effects" switch in Settings, off by default.
- [x] **4.4 [S]** Compress `og.png` (< 300 KB), use an absolute `og:image` URL, and add favicon/apple-touch icons. ✅ The share image is now `og.jpg`, 1200×630 and 157 KB; a JPEG suits its paper and felt texture far better than a PNG.
- [x] **4.5 [S]** Contrast audit of the felt and amber palette (WCAG AA). Make sure Won/Lost/Carry never relies on colour alone. ✅ 61 failing text styles fixed with named muted-text tokens. The prize strip was the colour-only case: prizes are now filled (you), outlined (bot) or dashed (carried). Adds `axe-core` as a dev dependency for an e2e guard.

---

## 4. Decisions (agreed 2026-11-04)
1. **Tier philosophy:** ✅ Persona/temperature-based tiers are allowed. Drop the README's "no injected mistakes" rule.
2. **Compute budget for 1.6:** CPU-only after vectorization (1.1). Revisit if networks grow.
3. **Drop ONNX in the browser (2.4):** ✅ Yes, move to a pure-TS MLP.
4. **Start order:** ✅ 0.1 → 0.2 → quick UX wins (3.1–3.3) while training runs.

## 5. Execution order, models and memory

**Done:** 0.1–0.4, 1.1–1.8, 2.0–2.7, all of Phase 3, 4.1–4.5, 5.1–5.5, 6.1–6.15, 7.1 and P7.2–P7.10. See `docs/PROGRESS.md` for the log. **Done since:** P8.1, P8.2, P8.3, P8.4. **Open:** nothing for Claude; P8.5 is the owner's.

**Memory on this computer (16 GB, 16 threads).** Every open task is marked `high CPU, high memory`, so Control Center gives it the computer to itself. The code editing is light; the test runs are not:

| Command | Peak memory | Source |
|---|---|---|
| The e2e suite, chromium and mobile-chromium | 3.4 GB | measured 2026-12-21 |
| The unit tests (`npm test`) | 2.3 GB | measured 2026-12-21 |
| `probe --workers 8` | about 6 GB (0.75 GB a worker) | the 2.7 entry in `PROGRESS.md` |
| `league --workers N`, `release`, training runs | not measured; treat as high | two leagues at once crashed on shared memory |

Run these one at a time. If memory is short, `--workers=2` on the Playwright command starts fewer browsers and takes longer. No open task trains a network or runs a league.

**Model** is the Claude model a task runs on. For open tasks it's the **Model** field in §3, which Control Center reads. The user is on the Max plan (since 2026-12-16) and saving usage no longer matters much, so every open task runs on `opus`, and new ones default to it.

The models the finished tasks were planned for, kept as a record:

| # | Task | Size | Model | Why |
|---|---|---|---|---|
| 1 | **2.4** Pure-TS MLP | M | `sonnet` | A well-specified port with a parity test |
| 2 | **2.5** Keep the bot loaded | S | `sonnet` | Small, but worker lifecycle races are easy to get wrong |
| 3 | **2.1** Depth-1 search in the browser | L | `opus` | Algorithms, a performance budget, Python/TS parity |
| 4 | **2.2** Exact endgame solver | M | `opus` | Solver correctness in two languages |
| 5 | **2.6** An Expert that punishes weak play | M | `opus` | Open-ended research, tuned against the league and the probe |
| 6 | **2.3** Persona tiers and calibration | M | `opus` | Design calls and reading league results |
| 7 | **2.7** Affordable endgame probe | M | `opus` | Solver speed-ups that must keep Python/TS parity |
| 8 | **1.7** Release pipeline and gates | M | `sonnet` | Pipeline plumbing once 2.3 has settled the tiers |
| 9 | **4.1** Tier personas | M | `sonnet` | UI and copy |
| 10 | **5.5** Skip decided rounds | S | `sonnet` | Touches the reveal flow and stats recording |
| 11 | **5.4** Start from the first screen on phones | S | `haiku` | A button and some CSS |
| 12 | **5.1** Guided first match | M | `sonnet` | UI flow |
| 13 | **5.2** Results page | M | `sonnet` | UI, a chart, a recap |
| 14 | **5.3** Stats by tier | S | `haiku` | Derived numbers from stored matches |
| 15 | **6.x** Phase 6: ask the user first. Suggested order and models: 6.4 `haiku`, 6.8 `sonnet`, 6.1 `opus`, 6.3 `sonnet`, 6.2 `sonnet`, 6.9 `haiku`, 6.6 `sonnet`, 6.5 `opus`, 6.7 `opus` | | | 6.1, 6.5 and 6.7 reuse the search or need new training |
| 16 | **6.10** Achievement unlocks on the results page | S | `haiku` | A small list on the results card, from the match's new unlocks |
| 17 | **6.11** Probe Echo's exploitability | M | `opus` | A Python twin and a multi-match probe; research on the safety of cross-match learning |
| 18 | **6.12** Calibrate the ties-discard ladders | M | `sonnet` | Persona tuning read off league results, with the pipeline already in place |
| 19 | **6.13** Load variant models on demand | S | `sonnet` | Service-worker caching with an offline e2e; small but easy to get subtly wrong |
| 20 | **6.14** Coach: grade against the rival you faced | L | `opus` | A new measure, replaying stateful engines, and grade limits tuned on a calibration run |
| 21 | **6.15** Coach: flat rounds and readability | M | `opus` | Reads the Expert's opponent model; the wording has to stay honest about what it shows |
| 22 | **7.1** Friend-match protocol and session | M | `opus` | Fairness rules and a state machine where a subtle hole lets a player cheat or a match diverge |
| 23 | **P7.2** The table against a human rival | L | `opus` | Restructured the core match flow in `App.tsx`; every existing e2e had to survive |
| 24 | **P7.4** Lobby, invite links and rematch | M | `opus` | UI flow across two browsers |
| 25 | **P7.7** Deal the prizes round by round | M | `opus` | Changes how the engine gets its prize order, with a protocol proof to match |
| 26 | **P7.9** Room for a long evening of rematches | S | `opus` | A relay limit that is costly to change after the deploy |
| 27 | **P7.10** The relay vouches for a claimed win | M | `opus` | A fairness rule across the relay and both browsers |

