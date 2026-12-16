# Release candidates (13 cards)

Copies of the checkpoints that the 1.6 runs produced, kept in git because `training/runs/` is gitignored and these files existed only on one machine. The files are unchanged copies, so their SHA-256 hashes match the originals.

Use them from the repo root with the venv, for example:

```powershell
.venv\Scripts\python -m training.gops_rl league --deck-size 13 --games 3000 --output training/reports/<name> `
  --agent "search:training/releases/value-deck13-i120.pt" `
  --agent "ckpt:training/releases/ppo-deck13-u350.pt" `
  --agent "ckpt:training/releases/ppo-deck13-u2000.pt"
```

`--agent` takes one spec and can be repeated. The league adds the seven heuristics by default, so don't pass them again; use `--heuristics` to choose a subset.

## Files

| File | Source run and update | Config | Git revision of the run | SHA-256 |
|---|---|---|---|---|
| `value-deck13-i120.pt` | `training/runs/value-deck13/best.pt`, value iteration 120 (the run's best worst-target margin, −0.266) | `training/configs/value-deck13.yaml` | not recorded in its `run.json` | `f70fd03bba50ca617777624fc779eab8bd8d7c9ac41e2994585d2c717e9e390e` |
| `ppo-deck13-u350.pt` | `training/runs/ppo-deck13/checkpoints/checkpoint-0350.pt`, PPO update 350 | `training/configs/ppo-deck13.yaml` | `c945ff9` | `bcd6968367968f5892d5933108014b4fa39390d88a03454429475aaf5be4b15c` |
| `ppo-deck13-u2000.pt` | `training/runs/ppo-deck13/checkpoints/checkpoint-2000.pt`, PPO update 2000 (final) | `training/configs/ppo-deck13.yaml` | `c945ff9` | `6d37c43a791a171f7f352d81f5ff7633e4ae0aade4f85fc026eb863eaa9952fa` |
| `ppo-deck13-baseline-u825.pt` | `training/runs/ppo-deck13-baseline/checkpoints/checkpoint-0825.pt`, PPO update 825 | `training/configs/ppo-deck13-baseline.yaml` | `c0b3a54` | `411a08adcba748a113609453a245a209f1ebb368cc6d4e77ccc62e5ec699d740` |
| `ppo-deck13-baseline-u1050.pt` | `training/runs/ppo-deck13-baseline/checkpoints/checkpoint-1050.pt`, PPO update 1050 (final) | `training/configs/ppo-deck13-baseline.yaml` | `c0b3a54` | `90b1a673000792e9253f8ef13ebc0038575f71df3b2ac90e75d85a4076f02eee` |

`value-deck13-i120.pt` contains optimizer state as well as weights, as the trainer writes it. The weights are the same as the run's `checkpoints/checkpoint-0120.pt`.

`value-deck13-i120.gmlp` (SHA-256 `d972e3c11481411a19b5d7585d581c79869045f18c8b7f3e231c701fbfd38afd`) is the same value network as a browser search model (plan 2.1): the weights plus a `search` header with the reward, the 13 precomputed opening strategies and, since plan 2.2, `endgame` (`cards` 5, `tiebreak` 0.001: the last 5 rounds are solved exactly). It's derived, so regenerate it with `python -m training.gops_rl export-search`, which reproduces it byte for byte, then run `write-fixtures`, because `contracts/fixtures/search-parity.json` names it by hash.

## Quick-game checkpoints (plan 6.7)

| File | Source run and update | Config | SHA-256 |
|---|---|---|---|
| `value-deck9-i90.pt` | `training/runs/value-deck9/final.pt`, value iteration 90 (final) | `training/configs/value-deck9.yaml` | `8b958305e00d8ba28c689bbec773671b44b2d09ad4be35c0d33b126e9ea1d61d` |
| `value-deck7-i60.pt` | `training/runs/value-deck7/final.pt`, value iteration 60 (final) | `training/configs/value-deck7.yaml` | `1f89d470aeb508d3e4b1b59ed16593a78422b6f3d1bc2b69fa39b2bd360e1ae1` |

Both runs started from git revision `86a7e62` plus the 6.7 working tree. They're the Experts of `training/configs/tiers-quick9.json` and `tiers-quick7.json`, exported with `export-tiers --config … --output web/public/models/quick9` (or `quick7`). League them with `league --deck-size 9 --release web/public/models/quick9`.

## Ties-discard checkpoints (plan 6.7)

Under the "ties discard" rule a tied prize is lost instead of carried, which changes the values a position is worth, so each length has a value network trained under the rule (`ties: discard` in its config; the checkpoint's config says so, and `export-tiers` refuses a checkpoint trained under the other rule).

| File | Source run and update | Config | SHA-256 |
|---|---|---|---|
| `value-deck13-discard-i40.pt` | `training/runs/value-deck13-discard/checkpoints/checkpoint-0040.pt`, value iteration 40 (the run was stopped at 41 of 60: under the standard rule iteration 40 played as well as 120) | `training/configs/value-deck13-discard.yaml` | `9f9ffc27d6580d6c462c51992446d8d0b5a29bbc70b69d53305b04b65be7c6d5` |
| `value-deck9-discard-i70.pt` | `training/runs/value-deck9-discard/final.pt`, value iteration 70 (final) | `training/configs/value-deck9-discard.yaml` | `12041f55243d6fd551433b8b3589d9458c31d081b95c43c6b9cb4b8d2319dcf7` |
| `value-deck7-discard-i60.pt` | `training/runs/value-deck7-discard/final.pt`, value iteration 60 (final) | `training/configs/value-deck7-discard.yaml` | `d01b892e0f5557e239421c15b6ab6d380b0186e6812298faa0cdea9f05d02faf` |

They're the Experts of `training/configs/tiers-discard.json`, `tiers-quick9-discard.json` and `tiers-quick7-discard.json`, exported with `export-tiers --config … --output web/public/models/discard` (or `quick9-discard`, `quick7-discard`). League them with `league --ties discard --deck-size 7 --release web/public/models/quick7-discard`.

## Open-hand checkpoints (plan 6.7)

In an open-hand game the whole prize deck is dealt face up before round 1, so the prize order is known. These value networks read observation version 3 (v2 plus 12 slots with the upcoming prizes in order) and were trained with `order: open` in their config. `export-tiers` refuses a hidden-order checkpoint for an open-hand config, and the league refuses a v3 agent unless it runs with `--order open`.

| File | Source run and update | Config | SHA-256 |
|---|---|---|---|
| `value-deck13-open-i40.pt` | `training/runs/value-deck13-open/checkpoints/checkpoint-0040.pt`, value iteration 40 (the run stopped at 41 of 60 at its 1.8 h limit) | `training/configs/value-deck13-open.yaml` | `38be3b02223be439926f2fbb94ab1bbe616d0b33f1c0e12d7418cfeca57dbef6` |
| `value-deck13-discard-open-i40.pt` | `training/runs/value-deck13-discard-open/checkpoints/checkpoint-0040.pt`, value iteration 40 (stopped at 42 of 60 at its time limit) | `training/configs/value-deck13-discard-open.yaml` | `564435b5987e7a4995839bb1c837c170cc504789059ed20bf69dfef90974c0f3` |
| `value-deck9-open-i40.pt` | `training/runs/value-deck9-open/checkpoints/checkpoint-0040.pt`, value iteration 40 (stopped by hand at 42 of 70, a few minutes before its time limit) | `training/configs/value-deck9-open.yaml` | `8d3ae8b38490a41f9c44ede6d9d26c44d51a91be3c063941c0f25768b5409866` |
| `value-deck9-discard-open-i40.pt` | `training/runs/value-deck9-discard-open/checkpoints/checkpoint-0040.pt`, value iteration 40 (stopped by hand at 41 of 70) | `training/configs/value-deck9-discard-open.yaml` | `27781513d33a6f8ae537eb84d25e569ab1c15e19a8eec2100bb7aadfcf1185ea` |
| `value-deck7-open-i60.pt` | `training/runs/value-deck7-open/final.pt`, value iteration 60 (final) | `training/configs/value-deck7-open.yaml` | `a8e301db87a15d0ab7a8fa103606ba904679f536e8df120bdfd33828bb59c25e` |
| `value-deck7-discard-open-i60.pt` | `training/runs/value-deck7-discard-open/final.pt`, value iteration 60 (final) | `training/configs/value-deck7-discard-open.yaml` | `304a1fb0daf5c4c94bb290e3974e5386457a6c6eec35805f0735fbfb6736718e` |

They're the Experts of `training/configs/tiers-open.json`, `tiers-discard-open.json`, `tiers-quick9-open.json`, `tiers-quick9-discard-open.json`, `tiers-quick7-open.json` and `tiers-quick7-discard-open.json`, exported with `export-tiers --config … --output web/public/models/<folder>` (`open`, `discard-open`, `quick9-open`, …). The lower tiers are the hidden-order ones (they don't read the order). League them with `league --order open [--ties discard] --deck-size N --release web/public/models/<folder>`.

## League numbers (from `docs/PROGRESS.md`, plan 1.6)

Scores are the agent's score rate against each opponent, on the league's deals. The targets are in parentheses. The Elo figures come from different leagues, so compare the head-to-heads instead.

| Agent | Random (0.95) | Match-prize (0.75) | Old Expert (0.85) | Elo | vs search i120 |
|---|---:|---:|---:|---:|---:|
| `value-deck13-i120` (search) | 0.822 | 0.545 | 0.571 | +344 | — |
| `ppo-deck13-u350` | 0.860 | **0.788** | 0.750 | +458 | 0.443 |
| `ppo-deck13-baseline-u1050` | 0.896 | 0.680 | 0.726 | +448 | 0.453 |
| `ppo-deck13-baseline-u825` | 0.867 | **0.752** | 0.702 | +433 | 0.446 |
| `ppo-deck13-u2000` | 0.816 | 0.719 | 0.633 | +417 | 0.471 |

Sources: `training/reports/league-value-deck13/`, `league-ppo-deck13/` and `league-search-vs-ppo*/`. The search-vs-PPO rows are head-to-heads, from which the last column comes.

No bot here meets all three targets. Search is the only bot with a winning record against every PPO pick. See the plan's 1.6 entries for the details.

## The browser tiers (plan 2.3)

Since plan 2.3 the four tiers are engines, not checkpoints. `training/configs/tiers-v2.json` describes them, and `python -m training.gops_rl export-tiers` writes them to `web/public/models` (rerun `write-fixtures` afterwards, because `contracts/fixtures/tier-parity.json` names the files by hash):

| Tier | File | Engine | Source |
|---|---|---|---|
| Beginner | `beginner-v2.json` | persona: a noisy prize matcher that throws away a high card half the time | no network |
| Casual | `casual-v2.gmlp` | `ppo-deck13-baseline-u1050` at temperature 1.5, 60% mixed with a sloppy persona | `ppo-deck13-baseline-u1050.pt` |
| Skilled | `skilled-v2.gmlp` | `ppo-deck13-baseline-u1050` at temperature 1, 60% mixed with a precise prize matcher | `ppo-deck13-baseline-u1050.pt` |
| Expert | `expert-v2.gmlp` | search + exact endgame + safe exploitation (plan 2.6), with the 13 opening matrices | `value-deck13-i120.pt` |

The league report is `training/reports/league-tiers-v2/`. Evaluate the shipped tiers with `league` (the default `release:web/public/models`) or one file with `--agent tier:<file>`.

## v1 tiers

`v1-gmlp/` holds the four v1 tiers as the browser shipped them from plan 2.4 until 2.3 (the same weights as the ONNX files in `v1-onnx/`), with their manifest. `release:training/releases/v1-gmlp` evaluates them, for example to compare against `training/reports/league-release-v1/`.
