# Best-response probe, 5-card deck

- Created: 2026-11-05T15:21:35.228850+00:00
- Budget: 200 updates × 256 games = 51,200 training games, win_loss reward, seed 9182
- Score: a fresh PPO agent's greedy play against the frozen agent, over 2,000 held-out deals per seat.
- Exploitability is 2 × score − 1: 0 means the probe found no edge, 1 means it always wins. It's a lower bound, because a bigger budget can only find more.

| Agent | Probe score | 95% CI | Exploitability | Exact | Mean margin | Best update | Seconds |
|---|---:|---|---:|---:|---:|---:|---:|
| match-prize | 1.000 | 1.000 … 1.000 | 1.000 | 1.000 | +4.7 | 33 | 15 |
| random | 0.872 | 0.862 … 0.882 | 0.745 | 0.803 | +4.3 | 132 | 14 |
| noisy-match | 0.773 | 0.761 … 0.785 | 0.546 | 0.695 | +2.7 | 165 | 13 |
| ppo-400 | 0.994 | 0.992 … 0.997 | 0.989 | 0.999 | +3.8 | 198 | 14 |
| search-30 | 0.481 | 0.466 … 0.495 | -0.039 | 0.076 | +0.0 | 132 | 43 |
