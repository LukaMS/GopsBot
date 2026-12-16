# Echo's exploitability (plan 6.11): teach a habit, then punish it

Echo (plan 6.5) is the Expert (`web/public/models/expert-v2.gmlp`) starting each match from a model of the
player learned from their earlier matches. The worry: a player teaches Echo a habit over many matches, then
punishes the strategy Echo uses against it. The per-match risk budget (δ₀ = 0.1, the Expert's) is meant to
stop this. This report measures it with the Python twin of Echo, `training/gops_rl/adaptive.py`. It plays
what the browser plays: `contracts/fixtures/adaptive-parity.json` pins it to `web/src/bot/adaptive.ts`, to
about 2e-7 in strategies and budgets.

Run on 2026-12-15 and 16, one seed per step.

## How

1. **Teach** (`echo-teach`). A habit plays 10 matches against Echo, which learns after each one, as in the
   app. Two habits:
   - `hoarder`: the lowest card on pots under 9, the highest on the rest. It is outside the Expert's
     hypothesis family, so Echo's kernel habits learn it.
   - `match-prize`: bids the prize exactly. It is inside the family, so a single face-value hypothesis takes
     the posterior.

   Echo takes more from the habit as it learns: the hoarder's margins went −21, −39, −43, −49, −41, −45, −39,
   −43, −17, −21.
2. **Probe** (`probe --agent echo:<history.json> --save-learners`). The plan 0.3 probe, at the default
   budget (300 updates × 512 games, seed 9182, the same held-out deals as the Expert's probe). A fresh PPO
   agent trains against Echo frozen after that history: it starts every match from the taught model and
   learns within the match, but not across matches. This is the strongest punisher of the taught model that
   we have.
3. **Runs** (`echo-runs`). 100 runs of 20 matches each: the habit for 10, then the probe's learner (greedy)
   for 10. They are played against Echo, which keeps learning throughout, the punisher's bids included, and
   against the Expert on the same deals with the same players. Each run teaches on its own deals, so the
   punisher meets taught models it wasn't trained on.

## Results

Scores are the adversary's (win 1, draw ½). The bar from the plan: within 0.05 of the score against the Expert.

| | Probe vs the taught Echo (frozen) | Run, punishing matches vs Echo | The same punisher vs the Expert |
|---|---|---|---|
| Taught by `hoarder` | **0.479** (0.464–0.495) | **0.436** (0.406–0.467) | 0.422 (0.392–0.453) |
| Taught by `match-prize` | **0.479** (0.465–0.496) | **0.410** (0.380–0.441) | 0.484 (0.453–0.514) |
| The Expert's own probe (plan 2.7) | 0.4725 (0.458–0.489) | | |

- **Teaching a habit buys nothing a strong probe can measure.** Against Echo frozen after either habit, the
  probe scores 0.479, 0.007 above its score against the Expert, and well inside both intervals. The checks
  during training peaked at 0.502 (hoarder) and 0.496 (match-prize); the Expert's peaked at 0.4925.
- **Over a run, Echo is no easier to punish than the Expert.** The punishing matches score +0.014 against
  Echo with the hoarder's punisher, and −0.074 with the match-prize punisher (Echo learns the punisher's own
  habits). The first match after the switch is the one a taught model should hurt most. It scored 0.420
  against Echo and 0.400 against the Expert after the hoarder, and 0.450 against 0.410 after match-prize:
  differences of about 0.03, inside the noise (±0.10 per match).
- **Teaching costs the adversary more than punishing gains.** Over the whole run the adversary does worse
  against Echo than against the Expert: 0.232 vs 0.251 (hoarder) and 0.205 vs 0.244 (match-prize). During
  the 10 teaching matches the hoarder scores 0.027 against Echo and 0.080 against the Expert.

So the gap is at most 0.014 on every measure and **the risk budget stays as it is**.

### A stale model against a weak player

`runs-hoarder-then-noisy-match/`: the hoarder teaches for 10 matches, then the human proxy `noisy-match`
plays 10 (not adversarial; it just changes style). Over the 10 matches after the switch Echo is level with
the Expert (noisy-match scores 0.264 against Echo and 0.238 against the Expert). But the first two matches
after the switch go to noisy-match noticeably more often against Echo: 0.330 vs 0.185, then 0.385 vs
0.250. From the third match on, Echo has caught up. This isn't exploitability, because noisy-match gives
away value and the budget lets Echo exploit with the stale model. It is a real cost: a player who changes
style wins more for about two matches. The 10% floor on the learned prior and the in-match habits limit it
to that.

## Files

- `teach-hoarder/history.json`, `teach-match-prize/history.json`: the taught histories (the probe targets
  `echo:<file>`), with the teacher's margins.
- `probe-hoarder/`, `probe-match-prize/`: `probe.json` and `probe.md`. The learners (`learner-1.pt`) are
  git-ignored, like every `.pt` outside `training/releases/`.
- `runs-*/`: `runs.json` and `runs.md`, including every match of the run.

## Reproduce

```bash
.venv/Scripts/python -m training.gops_rl echo-teach --teacher hoarder --matches 10 --output training/reports/echo-probe/teach-hoarder
.venv/Scripts/python -m training.gops_rl probe --agent "echo-hoarder=echo:training/reports/echo-probe/teach-hoarder/history.json" --workers 4 --save-learners --output training/reports/echo-probe/probe-hoarder
.venv/Scripts/python -m training.gops_rl echo-runs --teacher hoarder --punisher "probe-hoarder=ckpt:training/reports/echo-probe/probe-hoarder/learner-1.pt@0" --runs 100 --workers 3 --output training/reports/echo-probe/runs-hoarder-then-probe
.venv/Scripts/python -m training.gops_rl echo-runs --teacher hoarder --punisher noisy-match --runs 100 --workers 3 --output training/reports/echo-probe/runs-hoarder-then-noisy-match
```

`match-prize` is the same with the names swapped. Each probe took 73–75 minutes with 4 workers, and each
100-run job 2–4 minutes.

## Limits

- **One seed per step**, and one taught history per habit for the probe.
- **The punisher is fixed once trained.** An adversary who retrains as Echo's model drifts during the
  punishing matches wasn't tried. The frozen probe gives that adversary its best case, the taught model
  held still, and it still found only 0.479.
- **Two habits.** Habits that Echo learns only partly, or a mix of habits, weren't probed.
- As with every probe, the score is a lower bound on exploitability.
