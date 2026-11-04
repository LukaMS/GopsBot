"""Batch-playing agents: learned policies and hand-written heuristic baselines.

Every agent implements ``choose_batch`` over a whole batch of games (a
``VectorGOPSEnvironment``) and returns 1-based bids. Stochastic agents also implement
``reseed`` so tournaments can give each matchup a reproducible stream.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Callable, Protocol

import numpy as np
import torch

from .environment import observation_version_for_size
from .model import ActorCritic
from .vector_env import BatchState

MAX_CARD = 13


class Agent(Protocol):
    """``observation_version`` (optional, default 1) selects the observation an agent is given."""

    name: str

    def choose_batch(
        self,
        observations: np.ndarray,
        legal_masks: np.ndarray,
        state: BatchState,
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
        self.model = ActorCritic.from_config(payload["config"]).to(device)
        self.observation_version = self.model.observation_version
        self.model.load_state_dict(payload["model_state"])
        self.model.eval()
        self.device = device
        self.temperature = temperature
        self.name = name or checkpoint.stem
        self.generator = torch.Generator(device=device).manual_seed(seed)
        self.update = int(payload["update"])

    def reseed(self, seed: int) -> None:
        self.generator = torch.Generator(device=self.device).manual_seed(seed)

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        del state, players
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
        self.observation_version = observation_version_for_size(int(self.session.get_inputs()[0].shape[1]))
        self.temperature = temperature
        self.name = name or model_path.stem
        self.random = np.random.default_rng(seed)

    def reseed(self, seed: int) -> None:
        self.random = np.random.default_rng(seed)

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        del state, players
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

_CARD_VALUES = np.arange(1, 14, dtype=np.int64)


def _nearest(legal_masks: np.ndarray, targets: np.ndarray, prefer_higher: bool = False) -> np.ndarray:
    """Per game, the legal card closest to the target; exact distance ties go low (or high)."""
    legal = legal_masks > 0
    distance = np.where(legal, np.abs(_CARD_VALUES - np.asarray(targets, dtype=np.float64)[:, None]), np.inf)
    closest = legal & (distance == distance.min(axis=1, keepdims=True))
    if prefer_higher:
        return MAX_CARD - closest[:, ::-1].argmax(axis=1)
    return closest.argmax(axis=1) + 1


def _lowest(legal_masks: np.ndarray) -> np.ndarray:
    return (legal_masks > 0).argmax(axis=1) + 1


def _highest(legal_masks: np.ndarray) -> np.ndarray:
    return MAX_CARD - (legal_masks[:, ::-1] > 0).argmax(axis=1)


def _pot(state: BatchState) -> np.ndarray:
    return state.carried_pot + state.current_prize


class RandomAgent:
    name = "random"

    def __init__(self, seed: int = 0):
        self.random = np.random.default_rng(seed)

    def reseed(self, seed: int) -> None:
        self.random = np.random.default_rng(seed)

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        del observations, state, players
        return np.where(legal_masks > 0, self.random.random(legal_masks.shape), -1.0).argmax(axis=1) + 1


class NearestPrizeAgent:
    """Bid the card closest to the face value of the current prize (ties go low).

    The original release gate calls this ``nearest-prize``; the league calls it ``match-prize``.
    """

    def __init__(self, name: str = "nearest-prize"):
        self.name = name

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        del observations, players
        return _nearest(legal_masks, state.current_prize)


class MatchPrizePlusOneAgent:
    """One-up the match-prize player: aim one card above the prize (ties go high)."""

    name = "match-prize+1"

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        del observations, players
        return _nearest(legal_masks, state.current_prize + 1, prefer_higher=True)


class PotAwareAgent:
    name = "pot-aware"

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        del observations, players
        deck_size = state.deck_size
        # np.rint rounds half to even, like Python's round().
        target = np.clip(np.rint(_pot(state) * deck_size / max(1, deck_size * 2)), 1, deck_size)
        return _nearest(legal_masks, target, prefer_higher=True)


class NoisyMatchAgent:
    """A human proxy: roughly matches the prize, bids up when a pot has carried, and is imprecise."""

    name = "noisy-match"

    def __init__(self, seed: int = 0, noise: float = 1.5, carry_weight: float = 0.5):
        self.noise = noise
        self.carry_weight = carry_weight
        self.random = np.random.default_rng(seed)

    def reseed(self, seed: int) -> None:
        self.random = np.random.default_rng(seed)

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        del observations, players
        target = state.current_prize + self.carry_weight * state.carried_pot
        target = target + self.random.normal(0.0, self.noise, size=target.shape)
        return _nearest(legal_masks, target)


class HoarderAgent:
    """Dumps its lowest card on small pots and spends its highest card only on big pots."""

    name = "hoarder"

    def __init__(self, big_pot: int = 9):
        self.big_pot = big_pot

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        del observations, players
        return np.where(_pot(state) >= self.big_pot, _highest(legal_masks), _lowest(legal_masks))


class AggressorAgent:
    """Overbids: aims two cards above the whole pot (prize plus carry), ties go high."""

    name = "aggressor"

    def __init__(self, margin: int = 2):
        self.margin = margin

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        del observations, players
        return _nearest(legal_masks, _pot(state) + self.margin, prefer_higher=True)


HEURISTICS: dict[str, Callable[[int], Agent]] = {
    "random": lambda seed: RandomAgent(seed),
    "match-prize": lambda seed: NearestPrizeAgent("match-prize"),
    "match-prize+1": lambda seed: MatchPrizePlusOneAgent(),
    "noisy-match": lambda seed: NoisyMatchAgent(seed),
    "pot-aware": lambda seed: PotAwareAgent(),
    "hoarder": lambda seed: HoarderAgent(),
    "aggressor": lambda seed: AggressorAgent(),
}
