# League evaluation

- Created: 2026-11-05T15:11:23.801001+00:00
- Deck size: 13 · games per seat per pair: 3000 · seed: 9182
- Ratings: bradley-terry, draws = half win, elo scale, anchored at mean = 0, 95% CI from 200 bootstrap samples

## Ratings

| # | Agent | Elo | 95% CI | Mean score rate |
|---|---|---:|---|---:|
| 1 | ppo-2m-u350 | +50 | +46 … +55 | 0.605 |
| 2 | search-i120 | +27 | +23 … +31 | 0.556 |
| 3 | ppo-270k-u825 | -77 | -81 … -73 | 0.340 |

## Head-to-head

Row player's score rate against the column player (win = 1, draw = ½), with the mean point margin in brackets.

| vs | ppo-2m-u350 | search-i120 | ppo-270k-u825 |
|---|---:|---:|---:|
| **ppo-2m-u350** | — | 0.44 (-0.6) | 0.77 (+8.8) |
| **search-i120** | 0.56 (+0.6) | — | 0.55 (-1.1) |
| **ppo-270k-u825** | 0.23 (-8.8) | 0.45 (+1.1) | — |
