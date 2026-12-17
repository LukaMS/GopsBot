# GOPS — Game of Pure Strategy

**Play it:** https://lukams.github.io/GopsBot/

A responsive, privacy-first web game for GOPS against bots built with self-play reinforcement learning. Everything runs in the browser: the bots live in a Web Worker as a pure-TypeScript network (small `.gmlp` weight files, no inference runtime), and there's no backend or account. The app installs as a PWA and plays offline.

- **Five rivals.** Pip (Beginner), Juno (Casual), Mara (Skilled) and Sable (Expert) are calibrated about 150 Elo apart. Sable plays a depth-1 matrix-game search with an exact endgame solver, plus safe exploitation of weak play. Echo (Adaptive) learns your bidding habits across matches on this device.
- **Variants.** A quick game with 7 or 9 cards, a "ties discard" rule, and open hand (the prize order dealt face up), each with its own calibrated bots.
- **More ways to play.** A daily deal, challenge links for an exact deal, a coach that grades your bids after the match against what the rival was actually bidding, watch mode (bot vs bot with commentary), a player rating, stats by tier and achievements.

## Quick start

```powershell
npm install --prefix web
npm run dev
```

The development server prints the local URL.

## Project layout

- `web/` — React, TypeScript, Vite, browser inference, and UI tests.
- `training/` — Python/PyTorch environment, PPO self-play, value iteration and search, league evaluation, release gates, and weight-file export.
- `contracts/` — versioned model manifest and cross-runtime fixtures.
- `docs/` — the improvement plan and progress log.

## Web commands

Run these from the repository root (they forward to `web/`) or inside `web/`.

```powershell
npm run dev        # development server with hot reload
npm run lint       # ESLint, zero warnings allowed
npm test           # Vitest unit and component tests
npm run build      # type-check and production build into web/dist
npm run preview    # serve the production build
npm run test:e2e   # Playwright browser tests (builds and serves on :4173)
```

## Training commands

Create a Python 3.11+ virtual environment, then install the locked dependencies:

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r training/requirements.lock
.venv\Scripts\python -m pytest training/tests
.venv\Scripts\python -m training.gops_rl train --config training/configs/ppo.yaml --device auto
.venv\Scripts\python -m training.gops_rl evaluate --run-dir training/runs/latest --games 10000
.venv\Scripts\python -m training.gops_rl export --run-dir training/runs/latest --output web/public/models
```

Training saves reproducible configuration, seeds, optimizer state, checkpoints, and evaluation reports under `training/runs/`. The checked-in web models are release artifacts; routine web builds never retrain them.

## GitHub Pages

Every push to `main` runs the full quality workflow (lint, unit tests, build, training tests and the desktop and phone browser tests) and then deploys the static app to https://lukams.github.io/GopsBot/. Pages is set to deploy from **GitHub Actions**.

## Rules

Each side bids Ace (1) through King (13) once. A diamond prize is revealed each round. The higher bid wins the current prize and any carried pot. Equal bids carry the pot forward (or, under "ties discard", throw it away). A pot tied on the final round is unawarded; awarded scores determine the match winner. Quick games use the same rules with 7 or 9 cards.

