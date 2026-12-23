# GOPS, the Game of Pure Strategy

**Play it:** https://lukams.github.io/GopsBot/

A card game for two with no luck in your hand: both players hold the same cards, and bid them in secret for the same prizes. Play five rivals in your browser, or a friend online. It works on a computer and on a phone, installs as an app, and plays offline.

<p>
  <img src="docs/images/table.jpg" alt="The table on a computer: a prize card, your hand and the list of finished rounds." height="330">
  <img src="docs/images/table-phone.jpg" alt="The same match on a phone." height="330">
</p>

## The rules

1. Each player holds the spades from ace (1) to king (13). The diamonds are the prizes.
2. Every round turns over one prize. Both players bid a card for it at the same time, and each card can be bid once.
3. The higher bid wins the prize, worth its number in points. After a tie the prize stays, and the next round is for both.
4. After 13 rounds the most points win.

Shorter matches (7 or 9 cards), discarded ties and a prize order that everyone can see are options.

## What's in it

- **Five rivals.** Pip, Juno, Mara and Sable each beat the one before about three times in four. Echo studies your past matches on this device and bids against your habits.
- **Online matches with a friend.** Share a link and play. Bids are sealed until both are in, hidden prizes are drawn by both browsers together, and nobody gets any helpers.
- **A review of your bids** after a match: which could have been better and by how much, and how easy you were to read. It was [checked against exact solutions](training/reports/coach-v4/README.md).
- **A daily deal**, challenge links, matches between two rivals to watch, a rating and achievements.
- **Privacy.** No accounts, cookies, ads or trackers. Your record stays in your browser. An online match goes through a relay that forgets it after a day.

## How the rivals work

Mara and Juno are small neural networks trained with PPO by playing against themselves and a pool of opponents. Sable looks one round ahead with a value network, solves each round as a matrix game, solves the last five rounds exactly, and leans on a weakness only as far as it can afford to. Pip follows simple rules with some noise. They all run in a Web Worker in plain TypeScript; there is no inference runtime and no server.

The [training guide](training/README.md) has the details, and `training/reports/` the measurements.

## Development

You need Node 22 or later.

```powershell
npm ci --prefix web
npm run dev            # prints the address
```

| Folder | What it is |
|---|---|
| `web/` | The app: React, TypeScript and Vite |
| `relay/` | The relay for online matches: a Cloudflare Worker ([how to run and deploy it](relay/README.md)) |
| `training/` | Training, evaluation and export of the rivals: Python and PyTorch |
| `contracts/` | Fixtures that keep the rules in TypeScript and Python the same |
| `docs/` | The plan and the progress log |

These run from the repository's root or from `web/`:

```powershell
npm run lint           # no warnings allowed
npm test               # unit and component tests
npm run build          # type check and production build, into web/dist
npm run test:e2e       # browser tests, once `npm ci --prefix relay` and `npx playwright install` have run
```

The browser tests run in Chromium at desktop and phone size, and in WebKit, Safari's engine. They serve the site on port 4173; set `GOPS_E2E_PORT` if that is taken.

Every push to `main` runs all the checks, and then publishes the site to GitHub Pages. [`CHANGELOG.md`](CHANGELOG.md) lists what changed.
