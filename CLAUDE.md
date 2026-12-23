# GOPS Bot — project guide

A browser game for GOPS (Game of Pure Strategy, 13 cards) against bots trained with self-play RL.

- `web/`: React 19 + TypeScript + Vite app. The bot runs in a Web Worker (a pure-TS MLP reading `.gmlp` weight files, no inference runtime).
- `training/`: Python/PyTorch PPO self-play, league evaluation, and `.gmlp` export.
- `relay/`: the online relay for friend matches (Cloudflare Worker + Durable Object). It knows no game rules. The user deploys it (P7.8), so a change here isn't live until they run `npm run deploy` again.
- `contracts/`: cross-runtime fixtures shared by the Python and TS tests.

## Where the work stands

- **Plan:** [`docs/IMPROVEMENT_PLAN.md`](docs/IMPROVEMENT_PLAN.md). In §3 the open tasks are listed in execution order, in the format of [`CONTROL_CENTER.md`](CONTROL_CENTER.md) with IDs like `P7.2`. Done tasks keep their old one-line form (`7.1`). §5 has the order at a glance, with the memory each task needs.
- **Progress log and working notes:** [`docs/PROGRESS.md`](docs/PROGRESS.md). Read it before starting a task.
- **`/next`** continues with the first open task in §3 that is ready. `/next 7.4` (or `P7.4`) runs a specific task.
- **Claude Control Center** syncs its task list from the plan file and starts Claude on the tasks. It reads each task's dependencies, files, load and model from the task's fields in the plan. **When you write or change tasks, follow `CONTROL_CENTER.md`.**
- **Deployment:** `origin` is https://github.com/LukaMS/GopsBot. Every push to `main` runs the CI workflow, which deploys GitHub Pages at https://lukams.github.io/GopsBot/. Finished work ships by itself, see "Shipping" below.

## Commands

Run web commands from `web/`, and Python commands from the repo root with the venv.

```bash
npm run lint && npm test && npm run build        # web checks
npx playwright test --project=chromium --project=mobile-chromium   # e2e, desktop + phone (builds, serves on :4173, or on GOPS_E2E_PORT if another program has that port); --project=mobile is WebKit, which CI runs too
.venv/Scripts/python -m pytest training/tests -q # training tests
npm test --prefix relay                          # relay tests (the e2e suite also starts a local relay; both need `npm ci --prefix relay` once)
.venv/Scripts/python -m training.gops_rl league --games 3000 --output training/reports/<name>
```

## Conventions

- **Fixed rules:** the rules engine (`web/src/game/engine.ts`) and the Python environment must agree. Any rules or observation change needs a fixture in `contracts/` and tests on both sides.
- **Observation contract:** the observation is versioned (`OBSERVATION_VERSION`). Never change features without bumping the version in TS, in Python and in the manifest.
- **Judging bot strength:** measure bots with the league harness (head-to-head, Bradley–Terry Elo), not the old `arenaElo`. The v1 baseline is `training/reports/league-release-v1/`.
- **Local storage:** player data lives under `gops.player-data.v1` and saved matches under `gops.match-in-progress.v1`, and the last online room (its seat token and sealed bid) under `gops.friend-match.v1`. Adding fields is fine if missing values fall back to defaults; renaming or removing fields needs a schema bump.
- **UI changes:** check both 1366×860 and 390×844 with screenshots, respect `prefers-reduced-motion`, and keep phone text ≥ 0.7 rem.
- **Committing:** one commit per plan task. Tick its checkbox in the plan and add an entry to `docs/PROGRESS.md` in the same commit.
- **Shipping (the user's standing instruction, 2026-12-21):** commit, push and merge finished work without asking. This replaces "the owner reviews and merges it" in `CONTROL_CENTER.md`.
  1. When a task is finished, verified and committed, run `node scripts/ship.mjs` (allow 10 minutes). It runs the checks the change needs, pushes to `main`, updates the local `main` and deletes the task branch. Do this before `complete_task`, so the next task starts from this one.
  2. Then run `node scripts/ship.mjs --ci` until it reports success or failure (exit code 3 means run it again). If GitHub's checks fail, fix the cause, commit and ship again.
  3. If it stops, fix the reason it gives. Never work around it: no force-push, no skipped or weakened tests, no direct `git push`. If two attempts don't fix it, leave the work on its branch and tell the user (`block_task` in a dashboard run).
  4. Don't ship unfinished work. An unfinished task stays committed on its branch, unticked.
- **Plan edits:**
  - Control Center matches open tasks by their ID, so never change or reuse an ID. Done tasks without a letter in their ID (`7.1`) are matched by their whole checkbox line, so don't reword those.
  - Put outcome notes on a `- ✅ …` line under the task, never on its checkbox line.
  - Add new tasks in execution order with **Deps**, **Files**, **Load**, **Model** (default `opus`) and **Verification**. A step only the user can do goes in the "Yours" table.
- **Memory:** this computer has 16 GB. Run heavy commands (the unit tests, the e2e suite, leagues, probes, training) one at a time. §5 of the plan has measured numbers. Mark a task `high memory` when it runs any of them.
