"""Depth-1 matrix-game search over a learned value function (plan 1.8; the Python side of 2.1).

GOPS hides nothing, so a value function V(position) is all the bot needs to play well. For every
pair of bids (mine, theirs) the next position is known up to the next prize, so the payoff of the
pair is the average of V over the possible reveals (or the exact final result in the last round).
Solving that matrix game gives a properly mixed strategy at every decision, which a policy head
trained by self-play does not (plan 0.4 found PPO policies collapse to almost deterministic, highly
exploitable play). The search bot's exploitability then depends only on how accurate V is: on 5
cards, exact values plus Gaussian noise of sd 0.1 still give an exploitability of only 0.09.

V here is the value head of an ``ActorCritic``: the expected final reward for the player to move,
from that player's observation of a position right after a prize is revealed.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import torch

from .model import ActorCritic
from .solver import solve_matrix_game
from .vector_env import BatchState, VectorGOPSEnvironment, shape_reward


class ValueSearchAgent:
    """Bids by solving the depth-1 matrix game over a value network."""

    def __init__(self, model: torch.nn.Module, reward: str, device: torch.device, seed: int = 0, name: str = "search", observation_version: int | None = None):
        self.model = model.eval()
        self.reward = reward
        self.device = device
        self.name = name
        self.observation_version = observation_version or getattr(model, "observation_version", 1)
        self.random = np.random.default_rng(seed)

    @classmethod
    def from_checkpoint(cls, checkpoint: Path, device: torch.device, seed: int = 0, name: str | None = None) -> "ValueSearchAgent":
        payload = torch.load(checkpoint, map_location=device, weights_only=False)
        model = ActorCritic.from_config(payload["config"]).to(device)
        model.load_state_dict(payload["model_state"])
        return cls(model, payload["config"].get("reward", "margin"), device, seed, name or f"search:{Path(checkpoint).stem}")

    def reseed(self, seed: int) -> None:
        self.random = np.random.default_rng(seed)

    def _values(self, deck_size: int, round_number: int, hands, unrevealed, prize, carried, scores) -> np.ndarray:
        environment = VectorGOPSEnvironment.from_positions(deck_size, round_number, hands, unrevealed, prize, carried, scores)
        observation = torch.as_tensor(environment.observe(0, self.observation_version), device=self.device)
        with torch.no_grad():
            values = [self.model(observation[start : start + 65536])[1] for start in range(0, observation.shape[0], 65536)]
        return torch.cat(values).double().cpu().numpy()

    def payoff_matrices(self, observations: np.ndarray, state: BatchState, players) -> list[tuple[np.ndarray, np.ndarray]]:
        """For each game: own legal cards, and the predicted value of every (own bid, rival bid) pair."""
        count = observations.shape[0]
        rows = np.arange(count)
        seats = np.broadcast_to(np.asarray(players, dtype=np.int64), (count,))
        own = observations[:, 0:13] > 0
        rival = observations[:, 13:26] > 0
        face_down = observations[:, 26:39] > 0
        scores = np.asarray(state.scores)
        own_score, rival_score = scores[rows, seats], scores[rows, 1 - seats]
        pot = np.asarray(state.current_prize) + np.asarray(state.carried_pot)
        deck_size, round_number = state.deck_size, state.round_number
        last_round = round_number == deck_size

        # One child row per (game, own bid, rival bid, next prize); the last round needs no values.
        layout, child_hands, child_unrevealed, child_prize, child_carried, child_scores = [], [], [], [], [], []
        for game in range(count):
            own_cards = np.nonzero(own[game])[0] + 1
            rival_cards = np.nonzero(rival[game])[0] + 1
            reveals = np.nonzero(face_down[game])[0] + 1
            layout.append((own_cards, rival_cards, reveals))
            if last_round:
                continue
            for bid in own_cards:
                for rival_bid in rival_cards:
                    gained = pot[game] if bid > rival_bid else 0
                    lost = pot[game] if bid < rival_bid else 0
                    carry = pot[game] if bid == rival_bid else 0
                    hands = np.stack([own[game], rival[game]])
                    hands[0, bid - 1] = False
                    hands[1, rival_bid - 1] = False
                    for revealed in reveals:
                        unrevealed = face_down[game].copy()
                        unrevealed[revealed - 1] = False
                        child_hands.append(hands)
                        child_unrevealed.append(unrevealed)
                        child_prize.append(revealed)
                        child_carried.append(carry)
                        child_scores.append((own_score[game] + gained, rival_score[game] + lost))
        values = (
            self._values(
                deck_size,
                round_number + 1,
                np.asarray(child_hands),
                np.asarray(child_unrevealed),
                np.asarray(child_prize),
                np.asarray(child_carried),
                np.asarray(child_scores),
            )
            if child_hands
            else np.zeros(0)
        )
        maximum = deck_size * (deck_size + 1) // 2
        result, cursor = [], 0
        for game, (own_cards, rival_cards, reveals) in enumerate(layout):
            if last_round:
                margin = own_score[game] - rival_score[game] + np.sign(own_cards[:, None] - rival_cards[None, :]) * pot[game]
                matrix = np.asarray(shape_reward(margin, maximum, self.reward), dtype=np.float64)
            else:
                size = len(own_cards) * len(rival_cards) * len(reveals)
                matrix = values[cursor : cursor + size].reshape(len(own_cards), len(rival_cards), len(reveals)).mean(axis=2)
                cursor += size
            result.append((own_cards, matrix))
        return result

    def solve(self, observations, legal_masks, state, players) -> tuple[np.ndarray, np.ndarray]:
        """Equilibrium bid distributions (N, 13) and the matrix-game values (N,) at each position."""
        probabilities = np.zeros(legal_masks.shape, dtype=np.float64)
        values = np.zeros(legal_masks.shape[0], dtype=np.float64)
        for game, (cards, matrix) in enumerate(self.payoff_matrices(observations, state, players)):
            values[game], strategy, _ = solve_matrix_game(matrix)
            probabilities[game, cards - 1] = strategy
        return probabilities, values

    def action_probabilities(self, observations, legal_masks, state, players) -> np.ndarray:
        return self.solve(observations, legal_masks, state, players)[0]

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        return sample_bids(self.action_probabilities(observations, legal_masks, state, players), legal_masks, self.random)


def sample_bids(probabilities: np.ndarray, legal_masks: np.ndarray, random: np.random.Generator, exploration: float = 0.0) -> np.ndarray:
    """Sample 1-based bids; with probability ``exploration`` a game bids a uniformly random legal card instead."""
    legal = (legal_masks > 0).astype(np.float64)
    if exploration > 0:
        probabilities = (1 - exploration) * probabilities + exploration * legal / legal.sum(axis=1, keepdims=True)
    cumulative = np.cumsum(probabilities, axis=1)
    draws = random.random(cumulative.shape[0]) * cumulative[:, -1]
    bids = (draws[:, None] < cumulative).argmax(axis=1) + 1
    fallback = legal.argmax(axis=1) + 1
    return np.where(legal[np.arange(bids.shape[0]), bids - 1] > 0, bids, fallback)
