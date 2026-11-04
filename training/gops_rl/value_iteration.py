"""Train a value network towards equilibrium values for depth-1 search (plan 1.8).

This is Shapley value iteration with a neural network. Each iteration:

1. a frozen copy of the network drives ``ValueSearchAgent`` self-play. Both seats bid from the
   solved matrix game, and with probability ``exploration`` a random legal card instead, so the
   positions a best response would steer towards get covered too;
2. every visited position's target is the value of its solved matrix game. The children use the
   frozen network, and the last round is exact, so each iteration backs exact results up one
   more round;
3. the value head is fitted to the targets of the last ``buffer_iterations`` iterations.

The network is an ``ActorCritic`` (its policy head is unused), so checkpoints load with
``ValueSearchAgent.from_checkpoint`` and fit the existing export and league tooling.
"""

from __future__ import annotations

import copy
import json
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import numpy as np
import torch
import yaml

from .environment import observation_size
from .model import ARCHITECTURES, ActorCritic
from .ppo import set_global_seed
from .search import ValueSearchAgent, sample_bids
from .vector_env import REWARD_KINDS, VectorGOPSEnvironment, deal_seeds


@dataclass(frozen=True)
class ValueIterationConfig:
    seed: int = 1
    deck_size: int = 5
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
    # Exact best-response exploitability every N iterations (0 = never; only feasible up to ~6 cards).
    evaluation_interval: int = 5

    def __post_init__(self) -> None:
        if self.reward not in REWARD_KINDS:
            raise ValueError(f"reward must be one of {', '.join(REWARD_KINDS)}")
        if self.architecture not in ARCHITECTURES:
            raise ValueError(f"architecture must be one of {', '.join(ARCHITECTURES)}")
        observation_size(self.observation_version)
        if not 0 <= self.exploration <= 1:
            raise ValueError("exploration must be between 0 and 1")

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
    environment = VectorGOPSEnvironment(config.deck_size)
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


def train_values(config_path: Path, run_dir: Path, device: torch.device, progress=print) -> Path:
    from .solver import best_response  # local import: solver imports agents/arena, which is fine but slow

    config = ValueIterationConfig.from_yaml(config_path)
    set_global_seed(config.seed)
    random = np.random.default_rng(config.seed)
    run_dir.mkdir(parents=True, exist_ok=True)
    checkpoints = run_dir / "checkpoints"
    checkpoints.mkdir(exist_ok=True)
    (run_dir / "run.json").write_text(json.dumps({"kind": "value-iteration", "config": asdict(config)}, indent=2), encoding="utf-8")
    model = ActorCritic(config.hidden_size, observation_size(config.observation_version), config.architecture, config.hidden_layers).to(device)
    optimizer = torch.optim.Adam(model.parameters(), lr=config.learning_rate)
    buffer: list[tuple[torch.Tensor, torch.Tensor]] = []
    metrics_path = run_dir / "metrics.jsonl"
    for iteration in range(1, config.iterations + 1):
        started = time.perf_counter()
        observations, targets, stats = collect_targets(model, config, device, random)
        buffer = (buffer + [(observations, targets)])[-config.buffer_iterations :]
        loss = fit_values(model, optimizer, torch.cat([item[0] for item in buffer]), torch.cat([item[1] for item in buffer]), config, device)
        metrics: dict[str, Any] = {"iteration": iteration, "valueLoss": loss, **stats, "seconds": round(time.perf_counter() - started, 2)}
        checkpoint = checkpoints / f"checkpoint-{iteration:04d}.pt"
        payload_config = {**asdict(config), "kind": "value-iteration"}
        if config.evaluation_interval and (iteration % config.evaluation_interval == 0 or iteration == config.iterations):
            agent = ValueSearchAgent(copy.deepcopy(model).eval(), config.reward, device, name=checkpoint.stem)
            metrics["exploitability"] = best_response(agent, config.deck_size, config.reward).value
            torch.save({"model_state": model.state_dict(), "update": iteration, "config": payload_config, "metrics": metrics}, checkpoint)
        with metrics_path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(metrics) + "\n")
        exploitability = f" exploitability={metrics['exploitability']:.4f}" if "exploitability" in metrics else ""
        progress(f"iteration={iteration:04d} loss={loss:.4f} positions={stats['positions']}{exploitability} ({metrics['seconds']:.1f}s)")
    torch.save({"model_state": model.state_dict(), "update": config.iterations, "config": {**asdict(config), "kind": "value-iteration"}, "metrics": {}}, run_dir / "final.pt")
    return run_dir
