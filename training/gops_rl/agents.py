"""Batch-playing agents: learned policies and hand-written heuristic baselines.

Every agent implements ``choose_batch`` and returns 1-based bids. Stochastic agents
also implement ``reseed`` so tournaments can give each matchup a reproducible stream.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Callable, Protocol

import numpy as np
import torch

from .environment import GameState
from .model import ActorCritic


class Agent(Protocol):
    name: str

    def choose_batch(
        self,
        observations: np.ndarray,
        legal_masks: np.ndarray,
        states: list[GameState],
        players: np.ndarray,
    ) -> np.ndarray: ...


def reseed(agent: Agent, seed: int) -> None:
    """Reset an agent's random stream if it has one."""
    method = getattr(agent, "reseed", None)
    if callable(method):
        method(seed)


# --------------------------------------------------------------------------- learned policies


class PolicyAgent:
    """A PyTorch checkpoint sampled at a given temperature (0 means greedy)."""

    def __init__(
        self,
        checkpoint: Path,
        device: torch.device,
        seed: int = 0,
        temperature: float = 1.0,
        name: str | None = None,
    ):
        payload = torch.load(checkpoint, map_location=device, weights_only=False)
        config = payload["config"]
        self.model = ActorCritic(int(config["hidden_size"])).to(device)
        self.model.load_state_dict(payload["model_state"])
        self.model.eval()
        self.device = device
        self.temperature = temperature
        self.name = name or checkpoint.stem
        self.generator = torch.Generator(device=device).manual_seed(seed)
        self.update = int(payload["update"])

    def reseed(self, seed: int) -> None:
        self.generator = torch.Generator(device=self.device).manual_seed(seed)

    def choose_batch(self, observations, legal_masks, states, players) -> np.ndarray:
        del states, players
        with torch.no_grad():
            observation = torch.as_tensor(observations, dtype=torch.float32, device=self.device)
            mask = torch.as_tensor(legal_masks, dtype=torch.float32, device=self.device)
            if self.temperature == 1.0:
                distribution, _ = self.model.distribution(observation, mask)
                probabilities = distribution.probs
            else:
                logits, _ = self.model(observation)
                masked = logits.masked_fill(mask <= 0, -1e9)
                if self.temperature <= 0:
                    return masked.argmax(dim=1).cpu().numpy() + 1
                probabilities = torch.softmax(masked / self.temperature, dim=1)
            actions = torch.multinomial(probabilities, 1, generator=self.generator).squeeze(1)
        return actions.cpu().numpy() + 1


class OnnxPolicyAgent:
    """A browser release model evaluated with onnxruntime, sampled like the web worker."""

    def __init__(self, model_path: Path, seed: int = 0, temperature: float = 1.0, name: str | None = None):
        import onnxruntime as ort

        self.session = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
        self.temperature = temperature
        self.name = name or model_path.stem
        self.random = np.random.default_rng(seed)

    def reseed(self, seed: int) -> None:
        self.random = np.random.default_rng(seed)

    def choose_batch(self, observations, legal_masks, states, players) -> np.ndarray:
        del states, players
        logits = self.session.run(["logits"], {"observation": observations.astype(np.float32)})[0].astype(np.float64)
        legal = legal_masks > 0
        if self.temperature <= 0:
            return np.where(legal, logits, -np.inf).argmax(axis=1) + 1
        gumbel = -np.log(-np.log(self.random.uniform(1e-12, 1.0, size=logits.shape)))
        return np.where(legal, logits / self.temperature + gumbel, -np.inf).argmax(axis=1) + 1


def release_agents(models_dir: Path, seed: int = 0, temperature: float = 1.0) -> list[OnnxPolicyAgent]:
    """Load every tier listed in a web release manifest, in manifest order."""
    manifest = json.loads((models_dir / "manifest.json").read_text(encoding="utf-8"))
    return [
        OnnxPolicyAgent(models_dir / entry["file"], seed + index, temperature, name=entry["difficulty"])
        for index, entry in enumerate(manifest["models"])
    ]


# --------------------------------------------------------------------------- heuristic baselines


def _legal_cards(mask: np.ndarray) -> np.ndarray:
    return np.flatnonzero(mask) + 1


def _nearest(legal: np.ndarray, target: float, prefer_higher: bool = False) -> int:
    sign = -1 if prefer_higher else 1
    return int(min(legal, key=lambda card: (abs(card - target), sign * card)))


def _pot(state: GameState) -> int:
    return state.carried_pot + int(state.current_prize or 0)


class RandomAgent:
    name = "random"

    def __init__(self, seed: int = 0):
        self.random = np.random.default_rng(seed)

    def reseed(self, seed: int) -> None:
        self.random = np.random.default_rng(seed)

    def choose_batch(self, observations, legal_masks, states, players) -> np.ndarray:
        del observations, states, players
        return np.asarray([int(self.random.choice(_legal_cards(mask))) for mask in legal_masks])


class NearestPrizeAgent:
    """Bid the card closest to the face value of the current prize (ties go low).

    The original release gate calls this ``nearest-prize``; the league calls it ``match-prize``.
    """

    def __init__(self, name: str = "nearest-prize"):
        self.name = name

    def choose_batch(self, observations, legal_masks, states, players) -> np.ndarray:
        del observations, players
        return np.asarray(
            [_nearest(_legal_cards(mask), int(state.current_prize or 1)) for mask, state in zip(legal_masks, states, strict=True)]
        )


class MatchPrizePlusOneAgent:
    """One-up the match-prize player: aim one card above the prize (ties go high)."""

    name = "match-prize+1"

    def choose_batch(self, observations, legal_masks, states, players) -> np.ndarray:
        del observations, players
        return np.asarray(
            [
                _nearest(_legal_cards(mask), int(state.current_prize or 1) + 1, prefer_higher=True)
                for mask, state in zip(legal_masks, states, strict=True)
            ]
        )


class PotAwareAgent:
    name = "pot-aware"

    def choose_batch(self, observations, legal_masks, states, players) -> np.ndarray:
        del observations, players
        choices = []
        for mask, state in zip(legal_masks, states, strict=True):
            target = min(state.deck_size, max(1, round(_pot(state) * state.deck_size / max(1, state.deck_size * 2))))
            choices.append(int(min(_legal_cards(mask), key=lambda card: (abs(card - target), -card))))
        return np.asarray(choices)


class NoisyMatchAgent:
    """A human proxy: roughly matches the prize, bids up when a pot has carried, and is imprecise."""

    name = "noisy-match"

    def __init__(self, seed: int = 0, noise: float = 1.5, carry_weight: float = 0.5):
        self.noise = noise
        self.carry_weight = carry_weight
        self.random = np.random.default_rng(seed)

    def reseed(self, seed: int) -> None:
        self.random = np.random.default_rng(seed)

    def choose_batch(self, observations, legal_masks, states, players) -> np.ndarray:
        del observations, players
        choices = []
        for mask, state in zip(legal_masks, states, strict=True):
            target = int(state.current_prize or 1) + self.carry_weight * state.carried_pot
            target += self.random.normal(0.0, self.noise)
            choices.append(_nearest(_legal_cards(mask), target))
        return np.asarray(choices)


class HoarderAgent:
    """Dumps its lowest card on small pots and spends its highest card only on big pots."""

    name = "hoarder"

    def __init__(self, big_pot: int = 9):
        self.big_pot = big_pot

    def choose_batch(self, observations, legal_masks, states, players) -> np.ndarray:
        del observations, players
        choices = []
        for mask, state in zip(legal_masks, states, strict=True):
            legal = _legal_cards(mask)
            choices.append(int(legal.max() if _pot(state) >= self.big_pot else legal.min()))
        return np.asarray(choices)


class AggressorAgent:
    """Overbids: aims two cards above the whole pot (prize plus carry), ties go high."""

    name = "aggressor"

    def __init__(self, margin: int = 2):
        self.margin = margin

    def choose_batch(self, observations, legal_masks, states, players) -> np.ndarray:
        del observations, players
        return np.asarray(
            [
                _nearest(_legal_cards(mask), _pot(state) + self.margin, prefer_higher=True)
                for mask, state in zip(legal_masks, states, strict=True)
            ]
        )


HEURISTICS: dict[str, Callable[[int], Agent]] = {
    "random": lambda seed: RandomAgent(seed),
    "match-prize": lambda seed: NearestPrizeAgent("match-prize"),
    "match-prize+1": lambda seed: MatchPrizePlusOneAgent(),
    "noisy-match": lambda seed: NoisyMatchAgent(seed),
    "pot-aware": lambda seed: PotAwareAgent(),
    "hoarder": lambda seed: HoarderAgent(),
    "aggressor": lambda seed: AggressorAgent(),
}
