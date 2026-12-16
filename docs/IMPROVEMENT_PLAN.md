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

**Order.** Open tasks are listed in the order to do them. Control Center and `/next` both take the first unchecked one, and §5 gives the same order with the model for each task. Done tasks are kept below, by phase.

**Keep task lines stable.** Control Center matches tasks by their checkbox line, because IDs like `1.7` have no letter prefix. If a line's text changes, the dashboard creates a new task and leaves the old one open, without its model. So when finishing a task, tick the box and put any outcome note on an indented `- ✅ …` line under it, not on the checkbox line.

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
- [ ] **6.13 [S] Load variant models on demand.** The offline precache (`web/vite-plugin-offline.ts`) holds every file in `web/public/models`, so a first visit downloads all the variant folders (about 8.5 MB; open hand added 4.2 MB). Precache only the standard 13-card folder and cache a variant's folder the first time it's played. *Done when:* a first visit precaches only the standard models, a variant played once still works offline, and `offline.spec.ts` covers both.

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

## 5. Execution order and models

**Done:** 0.1–0.4, 1.1–1.8, 2.0–2.7, all of Phase 3, 4.1–4.5, 5.1–5.5, 6.4, 6.8 and 6.1. See `docs/PROGRESS.md` for the log. The rest of Phase 6 is open, and it waits for the user to pick.

The open tasks in §3 are already in this order; `/next` and Control Center take the first unchecked one. Exception: while a long training run is going in the background, take the next task that doesn't need the CPU (a UI task) instead.

**Model** is the Claude model a task runs on in Control Center. It's set on each task in the dashboard (Task → Model). Control Center doesn't read it from this file, so if a task is ever re-created, set it again from this table. The rule of thumb: `opus` for open-ended research and algorithm work where a subtle mistake costs days, `sonnet` for well-specified features and UI, and `haiku` for small, mechanical changes.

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
