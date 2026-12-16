# Best-response probe, 13-card deck

- Created: 2026-12-16T01:24:42.866461+00:00
- Budget: 300 updates × 512 games = 153,600 training games, win_loss reward, seed 9182
- Score: a fresh PPO agent's greedy play against the frozen agent, over 2,000 held-out deals per seat.
- Exploitability is 2 × score − 1: 0 means the probe found no edge, 1 means it always wins. It's a lower bound, because a bigger budget can only find more.

| Agent | Probe score | 95% CI | Exploitability | Mean margin | Best update | Seconds |
|---|---:|---|---:|---:|---:|---:|
| echo-match-prize | 0.479 | 0.465 … 0.496 | -0.041 | +0.9 | 300 | 4518 |
