# GOPS Bot — project guide

A browser game for GOPS (Game of Pure Strategy, 13 cards) against bots trained with self-play RL.

- `web/`: React 19 + TypeScript + Vite app. The bot runs in a Web Worker (a pure-TS MLP reading `.gmlp` weight files, no inference runtime).
- `training/`: Python/PyTorch PPO self-play, league evaluation, and `.gmlp` export.
- `contracts/`: cross-runtime fixtures shared by the Python and TS tests.

## Where the work stands

- **Plan:** [`docs/IMPROVEMENT_PLAN.md`](docs/IMPROVEMENT_PLAN.md). Tasks have IDs like `1.1` with checkboxes. In §3 the open tasks are listed in execution order, and §5 repeats that order with the Claude model each task runs on.
- **Progress log and working notes:** [`docs/PROGRESS.md`](docs/PROGRESS.md). Read it before starting a task.
- **`/next`** continues with the first unchecked task in §3. `/next 4.1` runs a specific task.
- **Claude Control Center** syncs its task list from the plan file and runs tasks with `/next`. Each task's model is set in the dashboard, following the table in §5 of the plan.
- **Deployment:** `origin` is https://github.com/LukaMS/GopsBot. Every push to `main` runs the CI workflow, which deploys GitHub Pages at https://lukams.github.io/GopsBot/. Push only when the user asks.

## Commands

Run web commands from `web/`, and Python commands from the repo root with the venv.

```bash
npm run lint && npm test && npm run build        # web checks
npx playwright test --project=chromium --project=mobile-chromium   # e2e, desktop + phone (builds, serves on :4173)
.venv/Scripts/python -m pytest training/tests -q # training tests
.venv/Scripts/python -m training.gops_rl league --games 3000 --output training/reports/<name>
```

## Conventions

- **Fixed rules:** the rules engine (`web/src/game/engine.ts`) and the Python environment must agree. Any rules or observation change needs a fixture in `contracts/` and tests on both sides.
- **Observation contract:** the observation is versioned (`OBSERVATION_VERSION`). Never change features without bumping the version in TS, in Python and in the manifest.
- **Judging bot strength:** measure bots with the league harness (head-to-head, Bradley–Terry Elo), not the old `arenaElo`. The v1 baseline is `training/reports/league-release-v1/`.
- **Local storage:** player data lives under `gops.player-data.v1` and saved matches under `gops.match-in-progress.v1`. Adding fields is fine if missing values fall back to defaults; renaming or removing fields needs a schema bump.
- **UI changes:** check both 1366×860 and 390×844 with screenshots, respect `prefers-reduced-motion`, and keep phone text ≥ 0.7 rem.
- **Committing:** one commit per plan task. Tick its checkbox in the plan and add an entry to `docs/PROGRESS.md` in the same commit.
- **Plan edits:** Control Center matches tasks by the text of their checkbox line. Don't reword a task's checkbox line, and never append notes to it. Put outcome notes on an indented `- ✅ …` line under it. Add new tasks in execution order, give each one a model in §5, and set that model on the dashboard task.
