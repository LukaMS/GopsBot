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

With ``endgame_cards`` > 0 (plan 2.2) the last rounds skip the network: once each hand holds at
most that many cards, the agent plays the exact equilibrium of the rest of the game from
``ExactSolver``, so it never misplays the end. Five cards cost about 0.1 s per fresh position here
and about 12 ms in the browser; later rounds of the same game reuse the solved subtree.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import torch

from .model import ActorCritic
from .solver import ENDGAME_TIEBREAK, ExactSolver, _decode, solve_matrix_game
from .vector_env import BatchState, VectorGOPSEnvironment, shape_reward


class ValueSearchAgent:
    """Bids by solving the depth-1 matrix game over a value network."""

    # Matrix games the endgame solver may remember before it starts over (a few hundred MB).
    endgame_memo_limit = 500_000

    def __init__(
        self,
        model: torch.nn.Module,
        reward: str,
        device: torch.device,
        seed: int = 0,
        name: str = "search",
        observation_version: int | None = None,
        endgame_cards: int = 0,
        endgame_tiebreak: float = ENDGAME_TIEBREAK,
    ):
        self.model = model.eval()
        self.reward = reward
        self.device = device
        self.name = name
        self.observation_version = observation_version or getattr(model, "observation_version", 1)
        self.random = np.random.default_rng(seed)
        if endgame_cards < 0:
            raise ValueError("endgame_cards must be >= 0")
        self.endgame_cards = endgame_cards
        self.endgame_tiebreak = endgame_tiebreak
        self._endgame: ExactSolver | None = None

    @classmethod
    def from_checkpoint(
        cls, checkpoint: Path, device: torch.device, seed: int = 0, name: str | None = None, endgame_cards: int = 0
    ) -> "ValueSearchAgent":
        payload = torch.load(checkpoint, map_location=device, weights_only=False)
        model = ActorCritic.from_config(payload["config"]).to(device)
        model.load_state_dict(payload["model_state"])
        default_name = f"search-endgame:{Path(checkpoint).stem}" if endgame_cards else f"search:{Path(checkpoint).stem}"
        return cls(model, payload["config"].get("reward", "margin"), device, seed, name or default_name, endgame_cards=endgame_cards)

    def endgame_solver(self, deck_size: int) -> ExactSolver:
        """The exact solver for the last ``endgame_cards`` rounds, created on first use."""
        solver = self._endgame
        if solver is None or solver.deck_size != deck_size:
            solver = self._endgame = ExactSolver(deck_size, self.reward, tiebreak=self.endgame_tiebreak)
        elif solver.matrix_games > self.endgame_memo_limit:
            solver.clear()
        return solver

    def solve_endgame(self, observations, legal_masks, state, players) -> tuple[np.ndarray, np.ndarray]:
        """Exact equilibrium bid distributions (N, 13) and values (N,), in the solver's reward units
        (the model's reward plus the tie-break)."""
        solver = self.endgame_solver(state.deck_size)
        own, rival, prizes, prize, carried, own_score, rival_score = _decode(observations, state, players)
        probabilities = np.zeros(legal_masks.shape, dtype=np.float64)
        values = np.zeros(legal_masks.shape[0], dtype=np.float64)
        for game in range(legal_masks.shape[0]):
            values[game], distribution = solver.strategy(
                int(own[game]), int(rival[game]), int(prizes[game]), int(prize[game] + carried[game]), int(own_score[game] - rival_score[game])
            )
            for card, probability in distribution.items():
                probabilities[game, card - 1] = probability
        return probabilities, values

    def reseed(self, seed: int) -> None:
        self.random = np.random.default_rng(seed)

    def _values(self, deck_size: int, round_number: int, hands, unrevealed, prize, carried, scores) -> np.ndarray:
        environment = VectorGOPSEnvironment.from_positions(deck_size, round_number, hands, unrevealed, prize, carried, scores)
        observation = torch.as_tensor(environment.observe(0, self.observation_version), device=self.device)
        with torch.no_grad():
            values = [self.model(observation[start : start + 65536])[1] for start in range(0, observation.shape[0], 65536)]
        return torch.cat(values).double().cpu().numpy()

    # Child positions evaluated per network call (about 16 MB of v2 observations).
    children_per_chunk = 1 << 16

    def payoff_matrices(self, observations: np.ndarray, state: BatchState, players) -> tuple[np.ndarray, np.ndarray]:
        """Own hands (N, k) as 1-based cards, and the predicted value of every (own bid, rival bid) pair (N, k, k).

        All games share the round, so every game has k cards per hand and k - 1 face-down prizes,
        and the children form a dense (game, own bid, rival bid, next prize) grid.
        """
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
        cards = deck_size - round_number + 1
        own_cards = np.nonzero(own)[1].reshape(count, cards)
        rival_cards = np.nonzero(rival)[1].reshape(count, cards)
        outcome = np.sign(own_cards[:, :, None] - rival_cards[:, None, :])  # +1 when the own bid wins
        if cards == 1:
            maximum = deck_size * (deck_size + 1) // 2
            margin = (own_score - rival_score)[:, None, None] + outcome * pot[:, None, None]
            return own_cards + 1, np.asarray(shape_reward(margin, maximum, self.reward), dtype=np.float64)

        reveals = np.nonzero(face_down)[1].reshape(count, cards - 1)
        matrices = np.empty((count, cards, cards), dtype=np.float64)
        chunk = max(1, self.children_per_chunk // (cards * cards * (cards - 1)))
        for start in range(0, count, chunk):
            part = slice(start, min(count, start + chunk))
            n = part.stop - part.start
            games = np.arange(n)[:, None]
            # Hands after each own bid (n, k, 13), after each rival bid, and prizes after each reveal (n, k - 1, 13).
            own_after = np.repeat(own[part, None, :], cards, axis=1)
            own_after[games, np.arange(cards), own_cards[part]] = False
            rival_after = np.repeat(rival[part, None, :], cards, axis=1)
            rival_after[games, np.arange(cards), rival_cards[part]] = False
            unrevealed_after = np.repeat(face_down[part, None, :], cards - 1, axis=1)
            unrevealed_after[games, np.arange(cards - 1), reveals[part]] = False

            shape = (n, cards, cards, cards - 1)
            hands = np.empty(shape + (2, 13), dtype=bool)
            hands[..., 0, :] = own_after[:, :, None, None, :]
            hands[..., 1, :] = rival_after[:, None, :, None, :]
            result = outcome[part, :, :, None]
            stake = pot[part, None, None, None]
            child_scores = np.stack(
                [
                    np.broadcast_to(own_score[part, None, None, None] + np.where(result > 0, stake, 0), shape),
                    np.broadcast_to(rival_score[part, None, None, None] + np.where(result < 0, stake, 0), shape),
                ],
                axis=-1,
            )
            values = self._values(
                deck_size,
                round_number + 1,
                hands.reshape(-1, 2, 13),
                np.broadcast_to(unrevealed_after[:, None, None, :, :], shape + (13,)).reshape(-1, 13),
                np.broadcast_to(reveals[part, None, None, :] + 1, shape).reshape(-1),
                np.broadcast_to(np.where(result == 0, stake, 0), shape).reshape(-1),
                child_scores.reshape(-1, 2),
            )
            matrices[part] = values.reshape(shape).mean(axis=3)
        return own_cards + 1, matrices

    def solve(self, observations, legal_masks, state, players) -> tuple[np.ndarray, np.ndarray]:
        """Equilibrium bid distributions (N, 13) and the matrix-game values (N,) at each position."""
        if state.deck_size - state.round_number + 1 <= self.endgame_cards:
            return self.solve_endgame(observations, legal_masks, state, players)
        probabilities = np.zeros(legal_masks.shape, dtype=np.float64)
        values = np.zeros(legal_masks.shape[0], dtype=np.float64)
        cards, matrices = self.payoff_matrices(observations, state, players)
        for game in range(matrices.shape[0]):
            values[game], strategy, _ = solve_matrix_game(matrices[game])
            probabilities[game, cards[game] - 1] = strategy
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


def opening_positions(deck_size: int = 13, version: int = 2) -> tuple[np.ndarray, np.ndarray, BatchState]:
    """Every round-1 position, one per first prize (prize p is row p - 1), seen from seat 0."""
    prizes = np.arange(1, deck_size + 1)
    hands = np.zeros((deck_size, 2, 13), dtype=bool)
    hands[:, :, :deck_size] = True
    unrevealed = np.zeros((deck_size, 13), dtype=bool)
    unrevealed[:, :deck_size] = True
    unrevealed[prizes - 1, prizes - 1] = False
    environment = VectorGOPSEnvironment.from_positions(
        deck_size, 1, hands, unrevealed, prizes, np.zeros(deck_size, dtype=np.int64), np.zeros((deck_size, 2), dtype=np.int64)
    )
    return environment.observe(0, version), environment.legal_mask(0), environment.view()


def opening_strategies(agent: ValueSearchAgent, deck_size: int = 13) -> tuple[np.ndarray, np.ndarray]:
    """The search bot's round-1 strategy (deck_size, 13) and game value (deck_size,) for each first prize.

    Round 1 is the costliest search (13 x 13 x 12 child positions) and depends only on the
    prize, so the browser ships these instead of computing them.
    """
    observations, masks, state = opening_positions(deck_size, agent.observation_version)
    return agent.solve(observations, masks, state, 0)


# Hand size from which the shipped search bot solves the rest of the game exactly (plan 2.2).
ENDGAME_CARDS = 5


def export_search_model(checkpoint: Path, output: Path, endgame_cards: int = ENDGAME_CARDS) -> dict:
    """Write a value-iteration checkpoint as a browser search model (a ``.gmlp`` with a ``search`` header).

    The header carries the reward the values are measured in, the 13 opening strategies, and
    (unless ``endgame_cards`` is 0) the exact endgame: from ``cards`` cards per hand the browser
    plays the solved equilibrium with the given ``tiebreak``. Returns a summary with the parity
    error and the file's SHA-256.
    """
    from .export import _export_checkpoint, _sha256

    agent = ValueSearchAgent.from_checkpoint(checkpoint, torch.device("cpu"))
    strategies, values = opening_strategies(agent)
    search = {
        "reward": agent.reward,
        "deckSize": 13,
        "openings": [[float(p) for p in row] for row in strategies],
        "openingValues": [float(v) for v in values],
    }
    if not 0 <= endgame_cards <= 6:
        raise ValueError("The browser solves endgames of at most 6 cards per hand")
    if endgame_cards:
        search["endgame"] = {"cards": endgame_cards, "tiebreak": ENDGAME_TIEBREAK}
    parity, update, version = _export_checkpoint(checkpoint, output, search)
    return {"file": str(output), "sha256": _sha256(output), "update": update, "observationVersion": version, "parityMaxDifference": parity}
