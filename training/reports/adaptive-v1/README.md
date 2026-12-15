# Echo (plan 6.5): does learning across matches pay?

Made with `node web/scripts/bench-adaptive.mjs --styles <style> --runs 8 --matches 16 --seed 1 --json <style>.json`
(from `web/`, run on 2026-12-15). Each style is a simulated player with a fixed habit. It plays 8 runs of 16 matches
against Sable (the shipped Expert, `expert-v2.gmlp`) and 8 runs against Echo, on the same deals. Echo learns
from the earlier matches of its run, as it does in the app (`playerBids` of the saved records, then
`AdaptiveEngine.learn`). So match 1 of a run is identical for both bots, and the gap opens from match 2 on.

Scores are the bot's (win 1, draw ½). Margins are the bot's points minus the player's, out of 91. That's
128 matches per bot per style. A score's standard error is about 0.03 overall and 0.05 within a block,
so the margins are the more sensitive measure.

| Style | Habit | Sable score | Echo score | Sable margin | Echo margin |
|---|---|---|---|---|---|
| `noisy-match` | in the family: prize + ½ carry, noise 1.5 | 0.785 | 0.852 | +16.2 | +19.8 |
| `aggressor` | in the family: pot + 2 | 0.836 | 0.953 | +19.5 | +35.5 |
| `hoarder` | outside: lowest card, highest on pots of 9+ | 0.898 | 0.965 | +18.4 | +30.3 |
| `sloppy` | outside: Pip's persona | 0.891 | 0.906 | +19.9 | +26.4 |
| `quirky` | outside: see below | 0.891 | 0.945 | +24.1 | +27.6 |
| `equilibrium` | strong: the search bot | 0.395 | 0.441 | -4.9 | -2.3 |
| `hoarder-then-equilibrium` | hoarder for 8 matches, then strong | 0.648 | 0.691 | +6.3 | +10.9 |
| ↳ matches 9–16 only | after the switch | 0.383 | 0.430 | -5.6 | -6.0 |

`noisy-match` and `aggressor` lie inside the Expert's hypothesis family, so the within-match model already
reads them. `hoarder`, `sloppy` (Pip's persona: noisy, wastes high cards half the time) and `quirky`
(King or Queen on prizes of 12+, the lowest card on 3 or less, otherwise prize + 1 with noise) don't.
`equilibrium` plays the search bot's equilibrium, so it stands in for a strong player.
`hoarder-then-equilibrium` builds a habit for 8 matches and then plays strong. It tests whether Echo
pays for a model that's gone stale.

Per-block tables are in the `.txt` files, and every match is in the `.json` files.

Both bots lose to the equilibrium player here (Sable 0.395, Echo 0.441). Plan 2.6 measured the Expert at
0.509 against `search-endgame` over 4,000 games in Python. Sable is unchanged by this task, so this is either noise
(about 2.5 standard errors) or a TS/Python difference worth a look. Either way Echo isn't worse than Sable.

**Not measured here:** a probe that learns to exploit Echo across matches (plan 6.11). The per-match
risk budget is the Expert's, so within one match a perfect opponent can take about as much from Echo as
from Sable. But that bound hasn't been checked with a probe for an adaptive prior.
