# Best-response probe, 13-card deck

- Created: 2026-11-05T15:31:04.601886+00:00
- Budget: 300 updates × 512 games = 153,600 training games, win_loss reward, seed 9182
- Score: a fresh PPO agent's greedy play against the frozen agent, over 2,000 held-out deals per seat.
- Exploitability is 2 × score − 1: 0 means the probe found no edge, 1 means it always wins. It's a lower bound, because a bigger budget can only find more.

| Agent | Probe score | 95% CI | Exploitability | Mean margin | Best update | Seconds |
|---|---:|---|---:|---:|---:|---:|
| match-prize | 1.000 | 1.000 … 1.000 | 1.000 | +59.3 | 50 | 92 |
| noisy-match | 0.977 | 0.973 … 0.982 | 0.955 | +27.6 | 300 | 94 |
| expert | 0.964 | 0.958 … 0.969 | 0.927 | +27.1 | 300 | 92 |
| ppo-2m-u350 | 0.950 | 0.944 … 0.957 | 0.901 | +20.4 | 250 | 86 |
| ppo-2m-u2000 | 0.878 | 0.868 … 0.888 | 0.756 | +22.4 | 300 | 85 |
| ppo-270k-u1050 | 0.989 | 0.986 … 0.993 | 0.979 | +27.9 | 300 | 84 |
