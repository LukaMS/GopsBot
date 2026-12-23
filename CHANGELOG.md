# Changelog

## 1.0.0 (2026-12-23)

The first full release.

### Playing

- The table fits every screen from a small phone to a large monitor, upright or sideways, without scrolling.
- Matches against a friend are fair: neither player sees the other's remaining cards, the prizes that are gone or the list of rounds until the match is over.
- The table helpers are off until you turn them on, for earlier players too.
- "Resign" replaces "Forfeit", and "Open order" replaces "Open hand".

### The review of your bids

- Rewritten. A bid counts as an error only if another card was clearly better both against perfect play and against what your rival had shown so far. The last seven cards are solved exactly.
- It now also says where you could have guessed your rival's card, and how easy yours was to guess.

### The site

- The home page, results and record have a new layout and clearer wording.
- New: "About and privacy", with the version and the licences of what the site uses.
- When a new version is ready, the home page offers to reload. After a crash there is a way back instead of an empty page.
- Tested in Safari's engine as well as in Chromium. In Safari, closing a dialog returns to the button that opened it.

## Before 1.0

The rivals, the daily deal, watch mode, achievements, shorter matches and other rules, Echo, offline play, and online matches with a friend were built between October and December 2026. [`docs/PROGRESS.md`](docs/PROGRESS.md) has the full history.
