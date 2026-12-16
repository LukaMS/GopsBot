"""Train a value network towards equilibrium values for depth-1 search (plan 1.8).

This is Shapley value iteration with a neural network. Each iteration:

1. a frozen copy of the network drives ``ValueSearchAgent`` self-play. Both seats bid from the
   solved matrix game, and with probability ``exploration`` a random legal card instead, so the
   positions a best response would steer towards get covered too;
2. every visited position's target is the value of its solved matrix game. The children use the
   frozen network, and the last round is exact, so each iteration backs exact results up one
   more round;
3. the value head is fitted to the targets of the last ``buffer_iterations`` iterations.

Every ``evaluation_interval`` iterations the search bot is scored against
``evaluation_opponents`` (agent spec -> target score rate; 0 means report only), plus the exact
exploitability on decks of at most ``exploitability_max_deck`` cards. The run stops at the first
of: every target met, ``iterations``, ``max_hours`` of wall-clock time, or ``patience``
evaluations in a row without improving the worst target margin. ``best.pt`` is the checkpoint
with the best worst-target margin.

The network is an ``ActorCritic`` (its policy head is unused), so checkpoints load with
``ValueSearchAgent.from_checkpoint`` and fit the existing export and league tooling.
"""

from __future__ import annotations

import copy
import json
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
import torch
import yaml

from .environment import check_order, check_ties, observation_size
from .model import ARCHITECTURES, ActorCritic
from .ppo import set_global_seed
from .search import ValueSearchAgent, sample_bids
from .vector_env import REWARD_KINDS, VectorGOPSEnvironment, deal_seeds


@dataclass(frozen=True)
class ValueIterationConfig:
    seed: int = 1
    deck_size: int = 5
    # The tie rule the values are for (plan 6.7): "carry" or "discard".
    ties: str = "carry"
    # The prize order (plan 6.7): "hidden", or "open" for open-hand games, which needs observation_version 3.
    order: str = "hidden"
    hidden_size: int = 64
    observation_version: int = 2
    architecture: str = "tanh"
    hidden_layers: int = 2
    reward: str = "win_loss"
    iterations: int = 30
    games_per_iteration: int = 1000
    exploration: float = 0.2
    buffer_iterations: int = 3
    epochs: int = 20
    minibatch_size: int = 512
    learning_rate: float = 1e-3
    # Evaluate (and save a checkpoint) every N iterations; 0 = only at the end.
    evaluation_interval: int = 5
    # Exact best-response exploitability at evaluations, on decks up to this size (5 cards: ~8 s).
    exploitability_max_deck: int = 5
    # Agent spec (as for ``league``) -> target score rate; 0 = report only.
    evaluation_opponents: dict[str, float] = field(default_factory=dict)
    evaluation_games: int = 500  # deals per seat
    evaluation_seed: int = 9182
    # Stop limits besides ``iterations`` (0 = off).
    max_hours: float = 0.0
    patience: int = 0

    def __post_init__(self) -> None:
        if self.reward not in REWARD_KINDS:
            raise ValueError(f"reward must be one of {', '.join(REWARD_KINDS)}")
        if self.architecture not in ARCHITECTURES:
            raise ValueError(f"architecture must be one of {', '.join(ARCHITECTURES)}")
        observation_size(self.observation_version)
        check_ties(self.ties)
        if (check_order(self.order) == "open") != (self.observation_version >= 3):
            raise ValueError("Open-hand values (order: open) read observation version 3, and only they do")
        if not 0 <= self.exploration <= 1:
            raise ValueError("exploration must be between 0 and 1")
        if any(not 0 <= target <= 1 for target in self.evaluation_opponents.values()):
            raise ValueError("evaluation_opponents targets must be score rates between 0 and 1")

    @classmethod
    def from_yaml(cls, path: Path) -> "ValueIterationConfig":
        return cls(**yaml.safe_load(path.read_text(encoding="utf-8")))


def collect_targets(
    model: ActorCritic, config: ValueIterationConfig, device: torch.device, random: np.random.Generator
) -> tuple[torch.Tensor, torch.Tensor, dict[str, float]]:
    """Play search self-play with a frozen copy of ``model`` and return (observations, targets) for both seats."""
    frozen = copy.deepcopy(model).eval()
    search = ValueSearchAgent(frozen, config.reward, device)
    games = config.games_per_iteration
    environment = VectorGOPSEnvironment(config.deck_size, config.ties)
    state = environment.reset(deal_seeds(random, games))
    observations, targets = [], []
    for _ in range(config.deck_size):
        bids = []
        for seat in (0, 1):
            observation = environment.observe(seat, config.observation_version)
            legal = environment.legal_mask(seat)
            probabilities, values = search.solve(observation, legal, state, np.full(games, seat))
            observations.append(observation)
            targets.append(values)
            bids.append(sample_bids(probabilities, legal, random, config.exploration))
        state = environment.step(*bids)
    margins = environment.scores[:, 0] - environment.scores[:, 1]
    stats = {"games": games, "positions": int(sum(len(target) for target in targets)), "drawRate": float(np.mean(margins == 0))}
    return torch.as_tensor(np.concatenate(observations)), torch.as_tensor(np.concatenate(targets), dtype=torch.float32), stats


def fit_values(model: ActorCritic, optimizer: torch.optim.Optimizer, observations: torch.Tensor, targets: torch.Tensor, config: ValueIterationConfig, device: torch.device) -> float:
    model.train()
    loss_value = 0.0
    for _ in range(config.epochs):
        permutation = torch.randperm(observations.shape[0])
        for start in range(0, observations.shape[0], config.minibatch_size):
            indices = permutation[start : start + config.minibatch_size]
            _, values = model(observations[indices].to(device))
            loss = torch.nn.functional.mse_loss(values, targets[indices].to(device))
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
            loss_value = float(loss.detach().cpu())
    return loss_value


def target_margin(scores: dict[str, float], targets: dict[str, float]) -> float | None:
    """The worst (score - target) over opponents that have a target; None when none do."""
    margins = [scores[spec] - target for spec, target in targets.items() if target > 0]
    return min(margins) if margins else None


def evaluate(model: ActorCritic, config: ValueIterationConfig, device: torch.device, opponents: dict[str, Any], name: str) -> dict[str, Any]:
    from .solver import best_response, score_against  # local import: solver pulls in agents and arena

    agent = ValueSearchAgent(copy.deepcopy(model).eval(), config.reward, device, name=name)
    result: dict[str, Any] = {}
    if config.deck_size <= config.exploitability_max_deck:
        result["exploitability"] = best_response(agent, config.deck_size, config.reward, ties=config.ties, order=config.order).value
    scores = {spec: score_against(agent, opponent, config.deck_size, config.evaluation_games, config.evaluation_seed, config.ties) for spec, opponent in opponents.items()}
    if scores:
        result["scores"] = scores
        margin = target_margin(scores, config.evaluation_opponents)
        if margin is not None:
            result["targetMargin"] = margin
    return result


def train_values(config_path: Path, run_dir: Path, device: torch.device, progress=print, resume: Path | None = None) -> Path:
    from .league_eval import parse_agent_spec  # local import: league_eval imports search lazily

    config = ValueIterationConfig.from_yaml(config_path)
    set_global_seed(config.seed)
    random = np.random.default_rng(config.seed)
    run_dir.mkdir(parents=True, exist_ok=True)
    checkpoints = run_dir / "checkpoints"
    checkpoints.mkdir(exist_ok=True)
    payload_config = {**asdict(config), "kind": "value-iteration"}
    model = ActorCritic(config.hidden_size, observation_size(config.observation_version), config.architecture, config.hidden_layers).to(device)
    optimizer = torch.optim.Adam(model.parameters(), lr=config.learning_rate)
    first, best_margin = 1, None
    if resume is not None:
        payload = torch.load(resume, map_location=device, weights_only=False)
        model.load_state_dict(payload["model_state"])
        if "optimizer_state" in payload:
            optimizer.load_state_dict(payload["optimizer_state"])
        first = int(payload["update"]) + 1
        best_margin = payload.get("best_margin")
        random = np.random.default_rng([config.seed, first])
        progress(f"resumed from {resume} at iteration {first}")
    (run_dir / "run.json").write_text(json.dumps({"kind": "value-iteration", "config": asdict(config)}, indent=2), encoding="utf-8")
    opponents = {}
    for index, spec in enumerate(config.evaluation_opponents):
        [opponent] = parse_agent_spec(spec, device, seed=config.evaluation_seed + 7 * index)
        opponents[spec] = opponent

    buffer: list[tuple[torch.Tensor, torch.Tensor]] = []
    metrics_path = run_dir / "metrics.jsonl"
    started_run, stale, stop_reason, iteration = time.perf_counter(), 0, "iteration limit", first - 1
    for iteration in range(first, config.iterations + 1):
        started = time.perf_counter()
        observations, targets, stats = collect_targets(model, config, device, random)
        buffer = (buffer + [(observations, targets)])[-config.buffer_iterations :]
        loss = fit_values(model, optimizer, torch.cat([item[0] for item in buffer]), torch.cat([item[1] for item in buffer]), config, device)
        metrics: dict[str, Any] = {"iteration": iteration, "valueLoss": loss, **stats, "seconds": round(time.perf_counter() - started, 2)}
        out_of_time = config.max_hours > 0 and (time.perf_counter() - started_run) / 3600 >= config.max_hours
        evaluated = bool(config.evaluation_interval and iteration % config.evaluation_interval == 0) or iteration == config.iterations or out_of_time
        message = ""
        if evaluated:
            checkpoint = checkpoints / f"checkpoint-{iteration:04d}.pt"
            metrics.update(evaluate(model, config, device, opponents, checkpoint.stem))
            margin = metrics.get("targetMargin")
            improved = margin is not None and (best_margin is None or margin > best_margin)
            if improved:
                best_margin, stale = margin, 0
            elif margin is not None:
                stale += 1
            payload = {
                "model_state": model.state_dict(),
                "optimizer_state": optimizer.state_dict(),
                "update": iteration,
                "config": payload_config,
                "metrics": metrics,
                "best_margin": best_margin,
            }
            torch.save(payload, checkpoint)
            if improved:
                torch.save(payload, run_dir / "best.pt")
            if "exploitability" in metrics:
                message += f" exploitability={metrics['exploitability']:.4f}"
            for spec, score in metrics.get("scores", {}).items():
                message += f" {spec}={score:.3f}"
        with metrics_path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(metrics) + "\n")
        progress(f"iteration={iteration:04d} loss={loss:.4f} positions={stats['positions']}{message} ({metrics['seconds']:.1f}s)")
        if evaluated and metrics.get("targetMargin") is not None and metrics["targetMargin"] >= 0:
            stop_reason = "targets met"
            break
        if out_of_time:
            stop_reason = f"time limit ({config.max_hours:g} h)"
            break
        if evaluated and config.patience and stale >= config.patience:
            stop_reason = f"no improvement in {config.patience} evaluations"
            break
    torch.save({"model_state": model.state_dict(), "update": iteration, "config": payload_config, "metrics": {}}, run_dir / "final.pt")
    summary = {"stopReason": stop_reason, "iterations": iteration, "hours": round((time.perf_counter() - started_run) / 3600, 3), "bestTargetMargin": best_margin}
    (run_dir / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    progress(f"stopped: {stop_reason} after iteration {iteration}")
    return run_dir
