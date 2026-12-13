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


def action_probabilities(
    agent: Agent,
    observations: np.ndarray,
    legal_masks: np.ndarray,
    state: BatchState,
    players: np.ndarray,
) -> np.ndarray:
    """Each game's bid distribution, shape (N, 13): column ``c`` is the chance of bidding ``c + 1``.

    Agents with an ``action_probabilities`` method report it exactly. Agents without one must
    be deterministic, and their single bid becomes a one-hot row; a stochastic agent (one with
    ``reseed``) that lacks the method raises, since sampling would only estimate it.
    """
    method = getattr(agent, "action_probabilities", None)
    if callable(method):
        return np.asarray(method(observations, legal_masks, state, players), dtype=np.float64)
    if callable(getattr(agent, "reseed", None)):
        raise ValueError(f"Agent '{agent.name}' is stochastic but has no action_probabilities method")
    bids = np.asarray(agent.choose_batch(observations, legal_masks, state, players), dtype=np.int64)
    result = np.zeros(legal_masks.shape, dtype=np.float64)
    result[np.arange(bids.shape[0]), bids - 1] = 1.0
    return result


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

    def _probabilities(self, observations, legal_masks) -> torch.Tensor:
        """Bid probabilities at this agent's temperature (one-hot on the argmax when greedy)."""
        observation = torch.as_tensor(observations, dtype=torch.float32, device=self.device)
        mask = torch.as_tensor(legal_masks, dtype=torch.float32, device=self.device)
        if self.temperature == 1.0:
            distribution, _ = self.model.distribution(observation, mask)
            return distribution.probs
        logits, _ = self.model(observation)
        masked = logits.masked_fill(mask <= 0, -1e9)
        if self.temperature <= 0:
            return torch.nn.functional.one_hot(masked.argmax(dim=1), masked.shape[1]).to(masked.dtype)
        return torch.softmax(masked / self.temperature, dim=1)

    def action_probabilities(self, observations, legal_masks, state, players) -> np.ndarray:
        del state, players
        with torch.no_grad():
            return self._probabilities(observations, legal_masks).double().cpu().numpy()

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        del state, players
        with torch.no_grad():
            probabilities = self._probabilities(observations, legal_masks)
            if self.temperature <= 0:
                return probabilities.argmax(dim=1).cpu().numpy() + 1
            actions = torch.multinomial(probabilities, 1, generator=self.generator).squeeze(1)
        return actions.cpu().numpy() + 1


class _ReleasePolicyAgent:
    """A browser release model, sampled like the web worker. Subclasses supply ``_logits``."""

    observation_version: int

    def __init__(self, seed: int, temperature: float, name: str):
        self.temperature = temperature
        self.name = name
        self.random = np.random.default_rng(seed)

    def _logits(self, observations: np.ndarray) -> np.ndarray:
        raise NotImplementedError

    def reseed(self, seed: int) -> None:
        self.random = np.random.default_rng(seed)

    def action_probabilities(self, observations, legal_masks, state, players) -> np.ndarray:
        del state, players
        logits = self._logits(observations).astype(np.float64)
        legal = legal_masks > 0
        if self.temperature <= 0:
            best = np.where(legal, logits, -np.inf).argmax(axis=1)
            return np.eye(legal.shape[1])[best]
        scaled = np.where(legal, logits / self.temperature, -np.inf)
        weights = np.exp(scaled - scaled.max(axis=1, keepdims=True))
        return weights / weights.sum(axis=1, keepdims=True)

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        del state, players
        logits = self._logits(observations).astype(np.float64)
        legal = legal_masks > 0
        if self.temperature <= 0:
            return np.where(legal, logits, -np.inf).argmax(axis=1) + 1
        gumbel = -np.log(-np.log(self.random.uniform(1e-12, 1.0, size=logits.shape)))
        return np.where(legal, logits / self.temperature + gumbel, -np.inf).argmax(axis=1) + 1


class OnnxPolicyAgent(_ReleasePolicyAgent):
    """An ONNX model evaluated with onnxruntime (the v1 release was shipped this way)."""

    def __init__(self, model_path: Path, seed: int = 0, temperature: float = 1.0, name: str | None = None):
        import onnxruntime as ort

        super().__init__(seed, temperature, name or model_path.stem)
        self.session = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
        self.observation_version = observation_version_for_size(int(self.session.get_inputs()[0].shape[1]))

    def _logits(self, observations: np.ndarray) -> np.ndarray:
        return self.session.run(["logits"], {"observation": observations.astype(np.float32)})[0]


class MlpFilePolicyAgent(_ReleasePolicyAgent):
    """A ``.gmlp`` model (what the web app loads now), run with the same arithmetic as the browser."""

    def __init__(self, model_path: Path, seed: int = 0, temperature: float = 1.0, name: str | None = None):
        from .mlp_format import read_gmlp

        super().__init__(seed, temperature, name or model_path.stem)
        self.weights = read_gmlp(model_path)
        self.observation_version = self.weights.observation_version

    def _logits(self, observations: np.ndarray) -> np.ndarray:
        return self.weights.forward(observations)[0]


def release_agents(models_dir: Path, seed: int = 0, temperature: float = 1.0) -> list:
    """Load every tier listed in a web release manifest, in manifest order.

    Entries with an ``engine`` (the plan 2.3 tiers) are built by ``tiers.load_tier`` exactly as the
    browser plays them, and ``temperature`` must be 1. Older entries are policy networks (.gmlp or
    .onnx) sampled at ``temperature``.
    """
    manifest = json.loads((models_dir / "manifest.json").read_text(encoding="utf-8"))
    agents = []
    for index, entry in enumerate(manifest["models"]):
        if "engine" in entry:
            from .tiers import load_tier

            if temperature != 1.0:
                raise ValueError("Engine tiers set their own temperature; drop the '@' suffix")
            agents.append(load_tier(models_dir / entry["file"], seed + index, entry["difficulty"]))
            continue
        cls = MlpFilePolicyAgent if entry["file"].endswith(".gmlp") else OnnxPolicyAgent
        agents.append(cls(models_dir / entry["file"], seed + index, temperature, name=entry["difficulty"]))
    return agents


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

    def action_probabilities(self, observations, legal_masks, state, players) -> np.ndarray:
        del observations, state, players
        legal = (legal_masks > 0).astype(np.float64)
        return legal / legal.sum(axis=1, keepdims=True)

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

    def action_probabilities(self, observations, legal_masks, state, players) -> np.ndarray:
        """Exact: card c is bid when the noisy target lands between c's midpoints with its legal neighbours."""
        del observations, players
        legal = legal_masks > 0
        values = _CARD_VALUES.astype(np.float64)
        below = np.maximum.accumulate(np.where(legal, values, -np.inf), axis=1)
        previous = np.concatenate([np.full((legal.shape[0], 1), -np.inf), below[:, :-1]], axis=1)
        above = np.minimum.accumulate(np.where(legal, values, np.inf)[:, ::-1], axis=1)[:, ::-1]
        following = np.concatenate([above[:, 1:], np.full((legal.shape[0], 1), np.inf)], axis=1)
        mean = (state.current_prize + self.carry_weight * state.carried_pot).astype(np.float64)[:, None]
        lower = torch.special.ndtr(torch.as_tensor(((values + previous) / 2 - mean) / self.noise))
        upper = torch.special.ndtr(torch.as_tensor(((values + following) / 2 - mean) / self.noise))
        return np.where(legal, (upper - lower).numpy(), 0.0)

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
