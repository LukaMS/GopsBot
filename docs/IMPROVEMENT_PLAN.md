# GOPS Bot — Review & Improvement Plan

_Review date: 2026-11-04. Tasks are ordered so each phase unblocks the next. Check items off as they land._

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

---

## 3. Task plan

Legend: **[S]** small (< 1 h), **[M]** medium (half day), **[L]** large (1+ days). Every task has a done-when check.

### Phase 0 — Foundations
- [x] **0.1 [S]** Make an initial commit and rename `master` → `main` (or point CI at `master`). Stop tracking `.venv`/checkpoints (already in `.gitignore`; verify). *Done when:* `git log` shows the baseline and CI triggers on the right branch.
- [x] **0.2 [M]** Build an evaluation harness, `training/gops_rl/league_eval.py`:
  - round robin between any set of agents (checkpoints, heuristics, search bots), both seats;
  - Bradley–Terry Elo with bootstrap CIs, anchored at random = 0;
  - more heuristic baselines: `match-prize`, `match-prize+1`, `noisy-match` (a human proxy), `hoarder` (saves high cards), `aggressor`;
  - a JSON + Markdown report.
  *Done when:* it reproduces the table in §1. ✅ Baseline in `training/reports/league-release-v1/`.
- [x] **0.3 [M]** Add a best-response probe: train a fresh PPO agent for a fixed budget against a **frozen** policy and report its score rate as the real exploitability number. Replace the mislabeled `exploitabilityProbe`. ✅ `gops_rl/probe.py` and the `probe` command. On 5 cards it stays below the exact value and misses 0.0–0.15. At 13 cards, 154k training games score 0.88–0.99 against every PPO bot and 0.96 against old Expert, but only **0.467 against search**. It's a lower bound, so that's no proof search is unexploitable. The old field is now `worstBaselineShortfall`.
- [x] **0.4 [L]** Add an exact solver for small decks (n ≤ 6–7): backward induction with a zero-sum matrix-game LP at each state. Use it to measure **true exploitability** and to sanity-check the PPO pipeline on small decks before spending compute on 13 cards. ✅ `gops_rl/solver.py` adds `solve` and `exploitability` commands. Solving takes 0.2 s at 5 cards and 10–26 s at 7; an exact best response takes 2 s at 5 cards and 40 s at 6. **The sanity check failed:** on 5 cards, PPO's exploitability *rises* during training, from 0.79 to 0.999 (win/loss), even though it scores 0.45 against the exact solver. Entropy, LR and opponent-mix ablations don't fix it (see `docs/PROGRESS.md`).

### Phase 1 — Training pipeline upgrades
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
- [ ] **1.7 [M]** Update the release gates in `arena.py`/`export.py`: use head-to-head Elo between tiers (≥ 150 between adjacent tiers), the best-response probe for Expert, and a minimum score vs `noisy-match`. Drop the hand-picked `tier_updates`.

- [x] **1.8 [M]** *(added after 0.4)* Make training converge toward the equilibrium. *Done when:* 5-card exploitability < 0.2 with no loss of strength against the exact solver (PPO: 0.44). ✅ Policy-side fixes all failed: entropy, a uniform or moving KL magnet, checkpoint averaging and more diverse opponents stayed at 0.65–0.99. What works is **equilibrium value iteration plus depth-1 matrix-game search** (`value_iteration.py`, `search.py`, `train-value`). On 5 cards it reaches exploitability **0.076** after 30 iterations (2 min) and scores **0.502** against the exact solver (PPO 0.44) and 0.533 head to head against PPO. 6 cards (30 iterations, 6.7 s each): the search bot scores 0.499 against the 6-card exact solver (random scores 0.222) and 0.576 against match-prize. An exact best response against search bots isn't practical at 6 cards yet. This is the Python side of 2.1.

### Phase 2 — Search and difficulty redesign
- [ ] **2.1 [L]** **Depth-1 search for strong play.** At each decision:
  - for all 13×13 (my bid, opponent bid) pairs, compute immediate pot change plus V(next state), batched as 169 forward passes;
  - solve the matrix game (regret matching in TS: ~200 iterations, < 5 ms);
  - sample from the equilibrium mix.
  This gives the bot principled mixed strategies instead of a noisy policy head. It needs a well-trained value head, which comes from Phase 1.
- [ ] **2.2 [M]** **Exact endgame solver** (last ≤ 5 rounds) in TS and Python. The state space is tiny, so the bot never misplays the end. That's where humans notice mistakes most.
- [ ] **2.3 [M]** **Redefine the tiers by play style, not old checkpoints.** Proposed:
  | Tier | Engine | How it feels |
  |---|---|---|
  | Beginner | noisy match-prize persona (bids near the prize, sometimes wastes high cards) | readable and beatable |
  | Casual | strong policy at T = 1.5, mixed 30% with the heuristic | makes plausible but exploitable plays |
  | Skilled | strong policy head, T = 1 | solid, no search |
  | Expert | policy + depth-1 search + exact endgame | hard to beat over many games |
  | *(new)* Adaptive | Expert + opponent model of *your* bidding habits | punishes patterns |
  Calibrate with the 0.2 harness and target ≥ 150 Elo between adjacent tiers. Update the README's "no injected mistakes" rule to match. *(Decision point, see §4.)*
- [ ] **2.4 [M]** Replace onnxruntime-web with a pure-TS MLP: export the weights as a small binary/JSON plus the SHA-256 in the manifest, and keep the Python-vs-TS parity test. This removes the 14 MB WASM and makes 169-way search cheap. *Done when:* the bundle no longer ships `public/ort/` and the parity test passes at 1e-5.
- [ ] **2.5 [S]** Cache the loaded bot per difficulty and preload the selected tier while the user is on the home screen.

### Phase 3 — In-game fixes and QoL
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

### Phase 4 — Styling polish
- [ ] **4.1 [M]** Give each tier a persona: name, small avatar or crest, accent colour, and a one-line style ("Mirrors the prize", "Hoards Kings", "Plays the equilibrium"). Use it on the cards, in-game header and results. This reinforces the difference the new engines create.
- [x] **4.2 [M]** Motion pass: card flip, pot sweep, carry-stack growth, and a score ticker. All behind `prefers-reduced-motion`. ✅ Done while the 1.6 run trains: bids and prizes arrive face down and turn over, carried prizes fan out behind the current one and sweep away with the pot, and scores count up with a floating +N. With reduced motion everything lands at its end state at once.
- [x] **4.3 [S]** Optional subtle sound effects (deal, flip, win, carry), muted by default. ✅ Synthesized with Web Audio (no audio files), plus a low note when the bot takes the pot; a "Sound effects" switch in Settings, off by default.
- [x] **4.4 [S]** Compress `og.png` (< 300 KB), use an absolute `og:image` URL, and add favicon/apple-touch icons. ✅ The share image is now `og.jpg`, 1200×630 and 157 KB; a JPEG suits its paper and felt texture far better than a PNG.
- [x] **4.5 [S]** Contrast audit of the felt and amber palette (WCAG AA). Make sure Won/Lost/Carry never relies on colour alone. ✅ 61 failing text styles fixed with named muted-text tokens. The prize strip was the colour-only case: prizes are now filled (you), outlined (bot) or dashed (carried). Adds `axe-core` as a dev dependency for an e2e guard.

### Phase 5 — Flow improvements
- [ ] **5.1 [M]** First run: replace the auto-popup with a **guided first match** against Beginner, with inline coach tips for the first 3 rounds. Keep "How to play" available any time.
- [ ] **5.2 [M]** Results page:
  - a score-over-rounds chart;
  - round-by-round recap;
  - key moments (biggest pot, most wasteful bid, longest carry);
  - "Rematch same deal" (same seed);
  - "Try next tier" after a win, and "Change difficulty" scrolling straight to the picker.
- [ ] **5.3 [S]** Stats: break down by tier, show current and best streaks and last-10 form.

### Phase 6 — New features (pick in order of appeal)
- [ ] **6.1 [L] Coach / post-game analysis.** Use Expert's value net and search to grade each of your bids (expected-value loss vs best play) and highlight your 2–3 biggest mistakes. In-game "hint" button on Beginner/Casual.
- [ ] **6.2 [M] Your rating.** Estimate a player Elo from results against calibrated tiers ("You play at about Skilled level").
- [ ] **6.3 [M] Daily Deal.** Date-seeded prize order that's the same for everyone, played vs Expert, with a local streak and a shareable emoji result grid.
- [ ] **6.4 [S] Challenge links.** URL `?seed=…&tier=…` to send a friend the exact deal.
- [ ] **6.5 [L] Adaptive opponent** (see 2.3): track your bid-vs-prize tendencies across matches (locally) and best-respond.
- [ ] **6.6 [M] Watch mode.** Bot vs bot with commentary, to learn by watching Expert play.
- [ ] **6.7 [L] Variants.** Quick game (7 or 9 cards; needs deck size in the observation or per-size models), "ties discard" rule, and open-hand mode.
- [ ] **6.8 [M] PWA/offline install** (web manifest + service worker; the app is fully static).
- [ ] **6.9 [S] Achievements** (beat each tier, win without ties, win the final pot, etc.).

---

## 4. Decisions (agreed 2026-11-04)
1. **Tier philosophy:** ✅ Persona/temperature-based tiers are allowed. Drop the README's "no injected mistakes" rule.
2. **Compute budget for 1.6:** CPU-only after vectorization (1.1). Revisit if networks grow.
3. **Drop ONNX in the browser (2.4):** ✅ Yes, move to a pure-TS MLP.
4. **Start order:** ✅ 0.1 → 0.2 → quick UX wins (3.1–3.3) while training runs.

## 5. Execution order
**Done:** 0.1–0.4, 1.1–1.6, 1.8, 4.2–4.5, and all of Phase 3 (3.1–3.10). See `docs/PROGRESS.md` for the log.

**Remaining, in order.** `/next` takes the first unchecked item in this list.
1. ~~**1.1** Vectorized environment~~ ✅
2. ~~**1.2** Configurable reward~~ ✅
3. ~~**1.3** Opponent league (PFSP + heuristic opponents)~~ ✅
4. ~~**1.4** LR/entropy schedules + GAE~~ ✅
5. ~~**1.5** Observation v2 (Python **and** TS, with a shared fixture)~~ ✅
6. ~~**0.4** Exact solver for small decks. Use it to sanity-check the pipeline before the long run.~~ ✅ PPO self-play doesn't converge to the equilibrium (see 0.4)
7. ~~**1.8** Converge toward the equilibrium (added after 0.4)~~ ✅ value iteration + depth-1 search
8. ~~**1.6** Long training run~~ ✅ targets only partly met; see the plan entry
9. ~~**0.3** Best-response probe~~ ✅ search has no edge the probe can find; every PPO bot does
10. **1.7** New release gates
11. **2.4** Pure-TS MLP (drop onnxruntime-web)
12. **2.2** Exact endgame solver
13. **2.1** Depth-1 search (the Python version exists since 1.8; this is the TS/browser side)
14. **2.3** Persona tiers + calibration, together with **4.1** personas
15. **2.5** Cache/preload bot per tier
16. **4.2 → 4.5**, then **5.1 → 5.3**
17. **Phase 6**: ask which features to build first.
