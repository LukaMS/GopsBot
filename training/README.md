# Training and releasing policies

The trainer uses a shared actor-critic policy and masked discrete-action PPO. The learning agent is randomly assigned a seat for every game.

Each rollout splits its games across an opponent pool (`opponents.py`):

- `self_play_fraction` (0.5) against the current policy;
- `heuristic_fraction` (0.175) against `heuristic_opponents` (`match-prize`, `noisy-match`, `pot-aware`), so the learner is trained to punish human-like play;
- the rest against archived snapshots chosen by prioritized fictitious self-play (PFSP). It makes `snapshots_per_update` draws, weighted by `(1 − learner score rate) ** pfsp_exponent`, with a floor so beaten snapshots still come back now and then. The learner's running score rate against each snapshot is saved to `pfsp.json` in the run directory, so it carries over to `--resume`.

`metrics.jsonl` records the learner's score rate against every opponent group for each update.

The only reward comes at the end of the game, with no hand-written strategic shaping. Choose it with `reward` in the config: `win_loss` (+1/0/−1), `margin` (score difference ÷ maximum score), or `mixed` (`win_loss` + 0.1·`margin`, the default). `metrics.jsonl` logs the learner's `scoreRate` and `meanMargin` for every update, so runs with different rewards stay comparable.

Training schedules and advantages:

- **Learning rate:** decays linearly from `learning_rate` to `final_learning_rate`. The default, `null`, keeps it constant, because a decay to 0 cost about 100 Elo in a 51k-game A/B.
- **Entropy bonus:** anneals from `entropy_coefficient` (0.02) to `final_entropy_coefficient` (0.002).
- **Advantages:** generalized advantage estimation with `gamma` (1.0) and `gae_lambda` (0.95). With `gae_lambda: 1` the advantage is the plain final reward minus the value.

The schedules depend only on the update number, so `--resume` continues them exactly. `metrics.jsonl` logs `learningRate` and `entropyCoefficient` for every update.

## Observations and networks

The observation is versioned, and each model reads one version. The shipped v1 models use v1, and new runs pick theirs with `observation_version` in the config.

- **v1 (56 features):** both hands, the unrevealed prizes, the current prize, the carried pot, both scores, and the round.
- **v2 (60 features):** v1 plus four features, where P is the points in play (91 − both scores):
  - score difference;
  - P / 91;
  - pot ÷ P, the share of what's left that this round decides;
  - points needed to clinch.

`contracts/fixtures/observation-v2.json` holds both encodings for every round of the seed-42 match. The Python tests (`test_observation_contract.py`) and the web tests (`observation.test.ts`) must reproduce it exactly. After an intentional change, regenerate it with `python -m training.gops_rl write-fixtures` and bump the version on both sides.

The network is set by `architecture`: `tanh` (the v1 net) or `relu-layernorm` (Linear → LayerNorm → ReLU blocks). Its size is set by `hidden_layers` × `hidden_size`. Checkpoints store all three, so evaluation and export rebuild the right network. Older checkpoints without them load as v1, tanh, 2 layers. In the league, every agent gets observations in its own version; ONNX models report theirs through their input width, and `.gmlp` files in their header.

## Exact solver (small decks)

`gops_rl/solver.py` solves small decks exactly. Nothing in GOPS is hidden, so backward induction works: after each prize reveal the two bids form a matrix game over the values of the next positions, and each matrix game is solved as a linear program (a small built-in simplex, so no SciPy). The game is symmetric, so a fresh game is worth exactly 0 under every reward.

```powershell
# Value and equilibrium opening (5 cards: 0.2 s; 7 cards: 10-26 s)
.venv\Scripts\python -m training.gops_rl solve --deck-size 5
# Exact exploitability of heuristics and checkpoints trained on the same deck size (6 cards: ~40 s per agent)
.venv\Scripts\python -m training.gops_rl exploitability --deck-size 5 --checkpoints training/runs/deck5-sanity/checkpoints
```

**Exploitability** is the expected reward of the exact best response to an agent, using the training rewards (`--reward win_loss|margin|mixed`). For `win_loss` it ranges from 0 (unexploitable) to 1 (the best response wins every game). The report also shows each agent's simulated score against the equilibrium player (`--versus-games`).

Agents expose exact bid distributions through `action_probabilities`: policies, `random` and `noisy-match` compute them, and deterministic heuristics become one-hot rows. `training/configs/deck5.yaml` is the 5-card sanity run.

## Best-response probe

Above about 6 cards an exact best response isn't practical, so `gops_rl/probe.py` trains one: a fresh PPO agent plays only the frozen target for a fixed budget (default 300 updates × 512 games), and its score is the number. A target with a heavy search cost slows the probe to the search's speed. Search bots (`search:`, `search-endgame:`, `exploit:` and the Expert tier) therefore play their games in `--workers` processes, by default one per physical core (at most 8). The bids don't depend on the number of workers (`gops_rl/parallel.py`). The default probe of the Expert takes 63 min with `--workers 4` (`training/reports/probe-deck13-exploit-workers/`). Allow about 0.75 GB of memory per worker.

```powershell
.venv\Scripts\python -m training.gops_rl probe --agent "tier:web/public/models/expert-v2.gmlp" --output training/reports/probe
# On small decks, check the probe against the true value:
.venv\Scripts\python -m training.gops_rl probe --deck-size 5 --updates 200 --games-per-update 256 --exact --agent noisy-match
```

- **Exploitability** here is 2 × score − 1, the same scale as the exact solver's `win_loss` value. It can come out slightly below 0 when the probe finds nothing.
- **It's a lower bound.** A bigger budget can only find more, so compare agents at the same settings.
- **Deals:** training, picking the best snapshot and the reported score each use their own deals, so picking a snapshot doesn't inflate the score.

## Value iteration and depth-1 search

PPO self-play doesn't converge to the equilibrium. On 5 cards its policy ends up almost deterministic and 0.999 exploitable (plan 0.4/1.8). The alternative is a value network trained toward equilibrium values, with the bot playing by solving a matrix game at every decision:

```powershell
.venv\Scripts\python -m training.gops_rl train-value --config training/configs/value-deck5.yaml --run-dir training/runs/value-deck5
.venv\Scripts\python -m training.gops_rl exploitability --deck-size 5 --agent "search:training/runs/value-deck5/checkpoints/checkpoint-0030.pt"
```

- `ValueSearchAgent` (`search.py`) scores each (own bid, rival bid) pair by averaging V over the next prize reveal (the last round is exact), solves the matrix game, and samples from the equilibrium mix.
- `train-value` (`value_iteration.py`) alternates search self-play with a frozen copy of the network (plus `exploration` random bids) and fitting V to the solved matrix-game values. That is Shapley value iteration with a network.
- On 5 cards it reaches 0.076 exploitability in 30 iterations (about 2 minutes) and plays even with the exact solver.
- Use `search:<checkpoint>` as an agent spec in `league` and `exploitability`.

The 13-card run (plan 1.6) is `training/configs/value-deck13.yaml`:

```powershell
.venv\Scripts\python -m training.gops_rl train-value --config training/configs/value-deck13.yaml --run-dir training/runs/value-deck13
# after an interruption:
.venv\Scripts\python -m training.gops_rl train-value --config training/configs/value-deck13.yaml --run-dir training/runs/value-deck13 --resume training/runs/value-deck13/checkpoints/checkpoint-0100.pt
```

- **Evaluation:** every `evaluation_interval` iterations the search bot plays each entry of `evaluation_opponents` (agent spec → target score rate, where 0 means report only) for `evaluation_games` deals per seat. On decks of up to `exploitability_max_deck` cards it also gets the exact exploitability. Each evaluation saves a checkpoint, and `best.pt` keeps the best worst-target margin.
- **Stopping:** the run ends at the first of: every target met, `iterations`, `max_hours`, or `patience` evaluations in a row without improvement. `summary.json` records why it stopped.
- **Speed:** at 13 cards the search evaluates up to 13 × 13 × 12 = 2,028 child positions per decision. They're built as one dense array per round (`ValueSearchAgent.children_per_chunk` sets the batch). A 256×3 network takes about 1–2 minutes per 2,000-game iteration on CPU.

## Local workflow

From the repository root:

```powershell
.venv\Scripts\python -m training.gops_rl train `
  --config training/configs/ppo.yaml `
  --run-dir training/runs/my-run `
  --device auto

.venv\Scripts\python -m training.gops_rl evaluate `
  --run-dir training/runs/my-run `
  --games 10000 `
  --device auto

.venv\Scripts\python -m training.gops_rl export `
  --run-dir training/runs/my-run `
  --output web/public/models
```

## Environments

`environment.py` holds `GOPSEnvironment`, the readable one-game reference. Training and the arena use `vector_env.py`'s `VectorGOPSEnvironment`, which steps N games in lockstep on NumPy arrays. The parity tests (`tests/test_vector_env.py`) require it to match the reference exactly: deals, observations, masks, scores and rewards. Agents bid from a `BatchState`, which holds one row per game. Check the speed with:

```powershell
.venv\Scripts\python -m training.gops_rl bench-env
```

## League evaluation

`league` plays every pair of agents on identical deals from both seats. It fits Bradley–Terry Elo ratings (random = 0) with bootstrap 95% intervals and writes `league.json` and `league.md`:

```powershell
# Shipped web tiers plus every heuristic baseline (the default)
.venv\Scripts\python -m training.gops_rl league --games 3000 --output training/reports/league-release-v1

# Compare a new checkpoint, greedy and at T=0.5, against a few baselines only
.venv\Scripts\python -m training.gops_rl league `
  --agent new=ckpt:training/runs/my-run/checkpoints/checkpoint-0500.pt `
  --agent new-greedy=ckpt:training/runs/my-run/checkpoints/checkpoint-0500.pt@0 `
  --release web/public/models@0.5 `
  --heuristics random match-prize noisy-match
```

Agent specs are `[label=]kind[:path][@temperature]`. The kinds are:

- a heuristic: `random`, `match-prize`, `match-prize+1`, `noisy-match` (a human proxy), `pot-aware`, `hoarder` or `aggressor`;
- `ckpt:<file.pt>`, a PyTorch checkpoint;
- `onnx:<file.onnx>`, a single ONNX model (the v1 release is kept in `training/releases/v1-onnx/`);
- `mlp:<file.gmlp>`, a single browser weight file;
- `release:<models dir>`, every tier listed in that directory's `manifest.json`.

The deterministic heuristics beat each other in rock-paper-scissors cycles (for example, `match-prize+1` crushes `match-prize` but loses to `aggressor`). Their Elo is therefore only a summary, and the head-to-head matrix is the ground truth. `training/reports/league-release-v1/` is the baseline for the v1 models.

Use `--resume <checkpoint>` to continue an interrupted run. Evaluation caches each completed checkpoint immediately, so large arenas can also resume without repeating completed work.

## Cloud portability

Build the same environment from the repository root:

```powershell
docker build -f training/Dockerfile -t gops-trainer .
docker run --rm -v ${PWD}/training/runs:/app/training/runs gops-trainer train --config training/configs/ppo.yaml --run-dir training/runs/cloud --device cpu
```

On a CUDA host, add `--gpus all` and select `--device cuda`. The command-line interface, configurations, checkpoints, and output layout are identical locally and in a container.

## Release gates

- Each tier is a real checkpoint using the same sampling rule; easier bots do not receive injected mistakes.
- Adjacent tiers need at least 75 estimated Elo and non-overlapping 95% bootstrap score-rate intervals.
- Expert must win at least 70% against the combined random, nearest-prize, and pot-aware suite over the release arena.
- Export fails when calibration does not pass unless an explicit development-only override is supplied.
- Export writes `.gmlp` files (`gops_rl/mlp_format.py`; the browser reads them with `web/src/bot/mlp.ts`) and compares logits and values against PyTorch and fails above `1e-5` maximum absolute error. `contracts/fixtures/mlp-parity.json` holds a tanh and a LayerNorm net that both runtimes must reproduce.

The checked-in `web/public/models/evaluation.json` records the release evidence. Training checkpoints and optimizer state stay outside Git because they are reproducible and much larger than the browser artifacts.

