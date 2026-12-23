# GOPS — Game of Pure Strategy

**Play it:** https://lukams.github.io/GopsBot/

A responsive, privacy-first web game for GOPS against bots built with self-play reinforcement learning. Everything runs in the browser: the bots live in a Web Worker as a pure-TypeScript network (small `.gmlp` weight files, no inference runtime), and there's no account and no backend (only the optional online matches against a friend use a small relay). The app installs as a PWA and plays offline.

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
- `relay/` — the online relay for friend matches: a Cloudflare Worker with one Durable Object per room.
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
npm run test:e2e   # Playwright browser tests (builds and serves on :4173, with the relay on :8788)
```

The browser tests also need the relay's packages once: `npm ci --prefix relay`.

## Online play and the relay

Two people can play each other from two browsers: "Play a friend" on the home screen makes a room and its link, `?room=CODE`. Their messages go through the relay in `relay/`, which numbers them, keeps them for a day and passes them on. It holds no game rules; the browsers check each other's moves, and with a hidden prize order they draw each next prize together, so neither knows it before both bids are open. Without a relay address the home screen doesn't offer it, a room's link says online play isn't set up, and everything else works.

```powershell
npm ci --prefix relay
npm run dev --prefix relay                    # a local relay on http://127.0.0.1:8788
npm test --prefix relay                       # its tests, inside Cloudflare's local runtime
$env:VITE_RELAY_URL = 'http://127.0.0.1:8788' # then `npm run dev` as usual
```

### Putting the relay online (once)

It fits Cloudflare's free plan (checked in December 2026): 100,000 requests a day, and going over a limit makes requests fail until the next day instead of costing money.

1. Make a free account at https://dash.cloudflare.com/sign-up.
2. In `relay/`, run `npm ci`, then `npx wrangler login` and allow access in the browser window that opens.
3. Run `npm run deploy`. The first time it asks you to pick a `workers.dev` name. It prints the relay's address, like `https://gops-relay.<your-name>.workers.dev`; opening it should say "The GOPS relay is running."
4. On GitHub, under Settings → Secrets and variables → Actions → Variables, add the repository variable `VITE_RELAY_URL` with that address.
5. Redeploy the site: re-run the latest "Quality and GitHub Pages" run on `main`, or push anything.
6. Open `https://lukams.github.io/GopsBot/`, create a room under "Play a friend", open its link on a second device and play a match.

Deploy again only when `relay/` changes. If the site ever moves to another address, change `ALLOWED_ORIGINS` in `relay/wrangler.jsonc` first.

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

Every push to `main` runs the full quality workflow (lint, unit tests, build, relay tests, training tests and the desktop and phone browser tests) and then deploys the static app to https://lukams.github.io/GopsBot/. Pages is set to deploy from **GitHub Actions**.

## Rules

Each side bids Ace (1) through King (13) once. A diamond prize is revealed each round. The higher bid wins the current prize and any carried pot. Equal bids carry the pot forward (or, under "ties discard", throw it away). A pot tied on the final round is unawarded; awarded scores determine the match winner. Quick games use the same rules with 7 or 9 cards.

