"""The training opponent pool: current self, PFSP-sampled snapshots and heuristic bots.

Each PPO rollout is split into groups of games, one group per opponent:

- about half against the current policy (self-play);
- a fixed share against heuristic bots (``match-prize``, ``noisy-match``, ``pot-aware``),
  so the learner is trained to punish human-like play rather than only its own style;
- the rest against archived snapshots chosen by prioritized fictitious self-play
  (PFSP): snapshots the learner still struggles against are sampled more often.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Sequence

import numpy as np
import torch

from .agents import HEURISTICS, Agent
from .model import ActorCritic

SELF_GROUP = "self"
HISTORICAL_PREFIX = "snapshot:"
HEURISTIC_PREFIX = "heuristic:"


class ModelOpponent:
    """Samples bids from an actor-critic with torch's global RNG, like the learner."""

    def __init__(self, model: ActorCritic, device: torch.device, name: str):
        self.model = model
        self.device = device
        self.name = name
        self.observation_version = model.observation_version

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        del state, players
        with torch.no_grad():
            distribution, _ = self.model.distribution(
                torch.as_tensor(observations, device=self.device),
                torch.as_tensor(legal_masks, device=self.device),
            )
            return distribution.sample().cpu().numpy() + 1


@dataclass(frozen=True)
class OpponentGroup:
    """``games`` rollout games against one opponent. ``name`` keys the per-opponent metrics."""

    name: str
    agent: Agent
    games: int


def split_evenly(total: int, parts: int) -> list[int]:
    """Split ``total`` into ``parts`` counts that differ by at most one (larger counts first)."""
    if parts <= 0:
        return []
    base, extra = divmod(total, parts)
    return [base + (1 if index < extra else 0) for index in range(parts)]


class PFSPTracker:
    """Tracks the learner's score rate against each snapshot and turns it into sampling weights.

    Weights follow AlphaStar's "hard" PFSP, ``(1 - x) ** exponent`` where ``x`` is the learner's
    score rate against that snapshot, with a floor so beaten snapshots are still revisited now
    and then (that guards against forgetting how to beat them). New snapshots start at 0.5.
    """

    def __init__(self, exponent: float = 2.0, smoothing: float = 0.25, floor: float = 0.02, path: Path | None = None):
        self.exponent = exponent
        self.smoothing = smoothing
        self.floor = floor
        self.path = path
        self.score_rates: dict[str, float] = {}
        if path is not None and path.exists():
            self.score_rates = {str(key): float(value) for key, value in json.loads(path.read_text(encoding="utf-8")).items()}

    def weights(self, snapshots: Sequence[str]) -> np.ndarray:
        rates = np.asarray([self.score_rates.get(name, 0.5) for name in snapshots], dtype=np.float64)
        weights = np.maximum((1.0 - rates) ** self.exponent, self.floor)
        return weights / weights.sum()

    def update(self, snapshot: str, learner_score_rate: float) -> None:
        previous = self.score_rates.get(snapshot, 0.5)
        self.score_rates[snapshot] = previous + self.smoothing * (learner_score_rate - previous)

    def save(self) -> None:
        if self.path is not None:
            self.path.write_text(json.dumps(self.score_rates, indent=2, sort_keys=True), encoding="utf-8")


class OpponentPool:
    """Builds each update's opponent groups and learns PFSP priorities from the results."""

    def __init__(
        self,
        hidden_size: int,
        device: torch.device,
        self_play_fraction: float,
        heuristic_fraction: float,
        heuristic_names: Sequence[str],
        snapshots_per_update: int,
        tracker: PFSPTracker,
        seed: int,
    ):
        unknown = [name for name in heuristic_names if name not in HEURISTICS]
        if unknown:
            raise ValueError(f"Unknown heuristic opponents {unknown}; choose from {', '.join(HEURISTICS)}")
        self.hidden_size = hidden_size
        self.device = device
        self.self_play_fraction = self_play_fraction
        self.heuristic_fraction = heuristic_fraction
        self.heuristics: list[Agent] = [HEURISTICS[name](seed + index) for index, name in enumerate(heuristic_names)]
        self.snapshots_per_update = snapshots_per_update
        self.tracker = tracker
        self.snapshots: list[Path] = []
        self._loaded: dict[Path, ActorCritic] = {}

    def add_snapshot(self, path: Path) -> None:
        if path not in self.snapshots:
            self.snapshots.append(path)

    def _snapshot_model(self, path: Path) -> ActorCritic:
        if path not in self._loaded:
            payload = torch.load(path, map_location=self.device, weights_only=False)
            model = ActorCritic.from_config(payload["config"]).to(self.device)
            model.load_state_dict(payload["model_state"])
            self._loaded[path] = model.eval()
        return self._loaded[path]

    def plan(self, model: ActorCritic, games: int, random: np.random.Generator) -> list[OpponentGroup]:
        heuristic_games = round(games * self.heuristic_fraction) if self.heuristics else 0
        snapshot_games = 0
        if self.snapshots and self.snapshots_per_update > 0:
            snapshot_games = round(games * max(0.0, 1.0 - self.self_play_fraction - self.heuristic_fraction))
        self_games = games - heuristic_games - snapshot_games

        groups = [OpponentGroup(SELF_GROUP, ModelOpponent(model, self.device, SELF_GROUP), self_games)]
        for agent, count in zip(self.heuristics, split_evenly(heuristic_games, len(self.heuristics)), strict=True):
            groups.append(OpponentGroup(HEURISTIC_PREFIX + agent.name, agent, count))
        if snapshot_games:
            names = [path.name for path in self.snapshots]
            picks = random.choice(len(self.snapshots), size=self.snapshots_per_update, p=self.tracker.weights(names))
            chosen, multiplicity = np.unique(picks, return_counts=True)
            counts = split_evenly(snapshot_games, self.snapshots_per_update)
            offset = 0
            for index, repeats in zip(chosen, multiplicity, strict=True):
                count = sum(counts[offset : offset + repeats])
                offset += repeats
                path = self.snapshots[int(index)]
                name = HISTORICAL_PREFIX + path.name
                groups.append(OpponentGroup(name, ModelOpponent(self._snapshot_model(path), self.device, name), count))
        return [group for group in groups if group.games > 0]

    def record(self, results: dict[str, tuple[float, int]]) -> None:
        """Feed back the learner's score rate per group (from ``Rollout.opponent_results``)."""
        for name, (score_rate, _) in results.items():
            if name.startswith(HISTORICAL_PREFIX):
                self.tracker.update(name[len(HISTORICAL_PREFIX) :], score_rate)
        self.tracker.save()
