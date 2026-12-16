"""A batched GOPS environment: N games stepped in lockstep with NumPy arrays.

``GOPSEnvironment`` stays the readable reference implementation; this module must agree
with it exactly (same deals, observations, masks, scores and rewards), which
``training/tests/test_vector_env.py`` checks on random games and the seed-42 fixture.

Every GOPS game lasts exactly ``deck_size`` rounds, so all games in a batch share one
round counter and finish together.
"""

from __future__ import annotations

import time
from dataclasses import dataclass

import numpy as np

from .environment import MAX_RANK, OBSERVATION_SIZES, ORDER_SLOTS, GOPSEnvironment, check_ties, observation_size

_CARDS = np.arange(1, MAX_RANK + 1)


def mulberry32_shuffles(seeds: np.ndarray, deck_size: int = MAX_RANK) -> np.ndarray:
    """Vectorized ``shuffled_prizes``: one Fisher-Yates shuffle per seed, shape (N, deck_size)."""
    state = (np.asarray(seeds, dtype=np.uint64) & np.uint64(0xFFFFFFFF)).astype(np.uint32)
    count = state.shape[0]
    rows = np.arange(count)
    prizes = np.tile(np.arange(1, deck_size + 1, dtype=np.int64), (count, 1))
    # uint32 arithmetic wraps modulo 2**32, exactly like Math.imul and ``>>> 0`` in TypeScript.
    with np.errstate(over="ignore"):
        for index in range(deck_size - 1, 0, -1):
            state = state + np.uint32(0x6D2B79F5)
            value = (state ^ (state >> np.uint32(15))) * (state | np.uint32(1))
            value ^= value + (value ^ (value >> np.uint32(7))) * (value | np.uint32(61))
            uniform = (value ^ (value >> np.uint32(14))).astype(np.float64) / 4294967296.0
            swap = (uniform * (index + 1)).astype(np.int64)
            held = prizes[:, index].copy()
            prizes[:, index] = prizes[rows, swap]
            prizes[rows, swap] = held
    return prizes


def deal_seeds(random: np.random.Generator, games: int) -> np.ndarray:
    """Draw per-game deal seeds one at a time, so deals match the original per-game loop."""
    return np.asarray([int(random.integers(0, 2**32, dtype=np.uint64)) for _ in range(games)], dtype=np.uint64)


REWARD_KINDS = ("win_loss", "margin", "mixed")
MIXED_MARGIN_WEIGHT = 0.1


def shape_reward(margin: np.ndarray, maximum_score: int, kind: str = "margin") -> np.ndarray:
    """Turn final score margins into rewards.

    - ``margin``: margin / maximum score, in [-1, 1] (the original reward);
    - ``win_loss``: +1 win, 0 draw, -1 loss, which is how players judge a bot;
    - ``mixed``: win_loss + 0.1 * margin, so a sure win still prefers a bigger margin.
    """
    if kind not in REWARD_KINDS:
        raise ValueError(f"Unknown reward kind '{kind}'; expected one of {', '.join(REWARD_KINDS)}")
    margin = np.asarray(margin)
    normalized = margin / float(maximum_score)
    if kind == "margin":
        return normalized
    outcome = np.sign(margin).astype(np.float64)
    return outcome if kind == "win_loss" else outcome + MIXED_MARGIN_WEIGHT * normalized


@dataclass(frozen=True)
class BatchState:
    """Read-only per-game state that heuristic agents bid from. Arrays have one row per game."""

    deck_size: int
    round_number: int
    current_prize: np.ndarray
    carried_pot: np.ndarray
    scores: np.ndarray
    # The tie rule (plan 6.7): "carry" or "discard".
    ties: str = "carry"


class VectorGOPSEnvironment:
    """N simultaneous GOPS games. Bids are 1-based card values; ``players`` may be a seat or one seat per game."""

    def __init__(self, deck_size: int = MAX_RANK, ties: str = "carry"):
        if not 2 <= deck_size <= MAX_RANK:
            raise ValueError("deck_size must be between 2 and 13")
        self.deck_size = deck_size
        self.ties = check_ties(ties)
        self.num_envs = 0
        self.rounds_played = 0
        self._ready = False

    @property
    def maximum_score(self) -> int:
        return self.deck_size * (self.deck_size + 1) // 2

    @property
    def complete(self) -> bool:
        return self.rounds_played == self.deck_size

    @property
    def round_number(self) -> int:
        """1-based number of the round being bid on (stays at ``deck_size`` once complete, like the reference)."""
        return min(self.rounds_played + 1, self.deck_size)

    @property
    def current_prize(self) -> np.ndarray:
        self._require_open()
        return self.prize_order[:, self.rounds_played]

    def reset(self, seeds: np.ndarray) -> BatchState:
        seeds = np.atleast_1d(np.asarray(seeds, dtype=np.uint64))
        count = seeds.shape[0]
        self.num_envs = count
        self._rows = np.arange(count)
        self.seeds = seeds & np.uint64(0xFFFFFFFF)
        self.prize_order = mulberry32_shuffles(seeds, self.deck_size)
        in_deck = _CARDS <= self.deck_size
        self.hands = np.broadcast_to(in_deck, (count, 2, MAX_RANK)).copy()
        self.unrevealed_prizes = np.broadcast_to(in_deck, (count, MAX_RANK)).copy()
        self.unrevealed_prizes[self._rows, self.prize_order[:, 0] - 1] = False
        self.carried_pot = np.zeros(count, dtype=np.int64)
        self.scores = np.zeros((count, 2), dtype=np.int64)
        self.bids = np.zeros((count, self.deck_size, 2), dtype=np.int64)
        self.rounds_played = 0
        self._ready = True
        return self.view()

    @classmethod
    def from_positions(
        cls,
        deck_size: int,
        round_number: int,
        hands: np.ndarray,
        unrevealed_prizes: np.ndarray,
        current_prize: np.ndarray,
        carried_pot: np.ndarray,
        scores: np.ndarray,
        ties: str = "carry",
        order: np.ndarray | None = None,
    ) -> "VectorGOPSEnvironment":
        """An environment set to arbitrary mid-game positions that all share ``round_number``.

        ``hands`` is (N, 2, 13) and ``unrevealed_prizes`` (N, 13), both boolean; the current
        prize is not in ``unrevealed_prizes``. The past deal is unknown (``bids`` stay zero). The
        future prizes are revealed in ascending order, or in ``order`` (N, prizes left after the
        current one), 1-based, when given (an open-hand position, plan 6.7), so these positions are
        for querying agents and stepping, not for replaying a seeded deal.
        """
        environment = cls(deck_size, ties)
        hands = np.asarray(hands, dtype=bool).copy()
        unrevealed = np.asarray(unrevealed_prizes, dtype=bool).copy()
        current_prize = np.asarray(current_prize, dtype=np.int64)
        count = current_prize.shape[0]
        left = deck_size - round_number + 1
        if hands.shape != (count, 2, MAX_RANK) or unrevealed.shape != (count, MAX_RANK):
            raise ValueError("hands must be (N, 2, 13) and unrevealed_prizes (N, 13)")
        if np.any(hands.sum(axis=2) != left) or np.any(unrevealed.sum(axis=1) != left - 1):
            raise ValueError(f"Round {round_number} needs {left} cards per hand and {left - 1} unrevealed prizes")
        if np.any(hands[:, :, deck_size:]) or np.any(unrevealed[:, deck_size:]):
            raise ValueError("Cards above the deck size are not allowed")
        rows = np.arange(count)
        if np.any((current_prize < 1) | (current_prize > deck_size)) or np.any(unrevealed[rows, current_prize - 1]):
            raise ValueError("The current prize must be a deck card that is not in unrevealed_prizes")
        environment.num_envs = count
        environment._rows = rows
        environment.seeds = np.zeros(count, dtype=np.uint64)
        environment.prize_order = np.zeros((count, deck_size), dtype=np.int64)
        environment.prize_order[:, round_number - 1] = current_prize
        if left > 1:
            if order is None:
                environment.prize_order[:, round_number:] = np.nonzero(unrevealed)[1].reshape(count, left - 1) + 1
            else:
                order = np.asarray(order, dtype=np.int64).reshape(count, left - 1)
                if np.any((order < 1) | (order > deck_size)):
                    raise ValueError("order holds a card outside the deck")
                given = np.zeros((count, MAX_RANK), dtype=bool)
                given[rows[:, None], order - 1] = True
                if np.any(given != unrevealed) or np.any(given.sum(axis=1) != left - 1):
                    raise ValueError("order must list each unrevealed prize once")
                environment.prize_order[:, round_number:] = order
        environment.hands = hands
        environment.unrevealed_prizes = unrevealed
        environment.carried_pot = np.asarray(carried_pot, dtype=np.int64).copy()
        environment.scores = np.asarray(scores, dtype=np.int64).reshape(count, 2).copy()
        environment.bids = np.zeros((count, deck_size, 2), dtype=np.int64)
        environment.rounds_played = round_number - 1
        environment._ready = True
        return environment

    def view(self) -> BatchState:
        self._require_reset()
        prize = np.zeros(self.num_envs, dtype=np.int64) if self.complete else self.current_prize
        return BatchState(self.deck_size, self.round_number, prize, self.carried_pot, self.scores, self.ties)

    def _seats(self, players: int | np.ndarray) -> np.ndarray:
        seats = np.broadcast_to(np.asarray(players, dtype=np.int64), (self.num_envs,))
        if np.any((seats != 0) & (seats != 1)):
            raise ValueError("players must be 0 or 1")
        return seats

    def legal_mask(self, players: int | np.ndarray) -> np.ndarray:
        self._require_reset()
        return self.hands[self._rows, self._seats(players)].astype(np.float32)

    def observe(self, players: int | np.ndarray, version: int = 1) -> np.ndarray:
        """The observation for each game from ``players``' seat, matching ``GOPSEnvironment.observe``.

        Shape (N, 56) for version 1, (N, 60) for version 2 and (N, 72) for version 3.
        """
        self._require_open()
        seats = self._seats(players)
        opponents = 1 - seats
        rows = self._rows
        observation = np.zeros((self.num_envs, observation_size(version)), dtype=np.float32)
        observation[:, 0:13] = self.hands[rows, seats]
        observation[:, 13:26] = self.hands[rows, opponents]
        observation[:, 26:39] = self.unrevealed_prizes
        observation[rows, 39 + self.current_prize - 1] = 1.0
        denominator = float(self.maximum_score)
        observation[:, 52] = self.carried_pot / denominator
        observation[:, 53] = self.scores[rows, seats] / denominator
        observation[:, 54] = self.scores[rows, opponents] / denominator
        observation[:, 55] = self.rounds_played / float(max(1, self.deck_size - 1))
        if observation.shape[1] > OBSERVATION_SIZES[1]:
            own = self.scores[rows, seats]
            rival = self.scores[rows, opponents]
            # The pot and the face-down prizes (see ``GOPSEnvironment.observe``).
            in_play = self.carried_pot + self.current_prize + self.unrevealed_prizes @ _CARDS
            observation[:, 56] = (own - rival) / denominator
            observation[:, 57] = in_play / denominator
            observation[:, 58] = (self.carried_pot + self.current_prize) / in_play
            observation[:, 59] = np.maximum(0, (rival + in_play - own) // 2 + 1) / denominator
        if observation.shape[1] > OBSERVATION_SIZES[2]:
            # The face-down prizes in the order they come (plan 6.7, open hand).
            upcoming = self.prize_order[:, self.rounds_played + 1 :]
            observation[:, 60 : 60 + upcoming.shape[1]] = upcoming / float(self.deck_size)
            assert upcoming.shape[1] <= ORDER_SLOTS
        return observation

    def step(self, bids_player_zero: np.ndarray, bids_player_one: np.ndarray) -> BatchState:
        """Play one round in every game. Raises ``ValueError`` without changing state if any bid is illegal."""
        self._require_open()
        bids = np.stack(
            [
                np.broadcast_to(np.asarray(bids_player_zero, dtype=np.int64), (self.num_envs,)),
                np.broadcast_to(np.asarray(bids_player_one, dtype=np.int64), (self.num_envs,)),
            ],
            axis=1,
        )
        rows = self._rows
        in_range = (bids >= 1) & (bids <= self.deck_size)
        safe = np.where(in_range, bids, 1) - 1
        legal = in_range & np.stack([self.hands[rows, 0, safe[:, 0]], self.hands[rows, 1, safe[:, 1]]], axis=1)
        if not legal.all():
            game, player = np.argwhere(~legal)[0]
            raise ValueError(f"Bid {int(bids[game, player])} is not available for player {int(player)} in game {int(game)}")

        self.hands[rows, 0, safe[:, 0]] = False
        self.hands[rows, 1, safe[:, 1]] = False
        pot = self.carried_pot + self.current_prize
        self.scores[:, 0] += np.where(bids[:, 0] > bids[:, 1], pot, 0)
        self.scores[:, 1] += np.where(bids[:, 1] > bids[:, 0], pot, 0)
        self.carried_pot = np.where((bids[:, 0] == bids[:, 1]) & (self.ties == "carry"), pot, 0)
        self.bids[:, self.rounds_played] = bids
        self.rounds_played += 1
        if not self.complete:
            self.unrevealed_prizes[rows, self.current_prize - 1] = False
        return self.view()

    def reward(self, players: int | np.ndarray, kind: str = "margin") -> np.ndarray:
        """Final reward from ``players``' seat (see ``shape_reward``); zero before the game ends."""
        self._require_reset()
        if not self.complete:
            return np.zeros(self.num_envs, dtype=np.float64)
        seats = self._seats(players)
        margin = self.scores[self._rows, seats] - self.scores[self._rows, 1 - seats]
        return shape_reward(margin, self.maximum_score, kind)

    def _require_reset(self) -> None:
        if not self._ready:
            raise RuntimeError("Call reset before using the environment")

    def _require_open(self) -> None:
        self._require_reset()
        if self.complete:
            raise RuntimeError("These games are already complete")


# --------------------------------------------------------------------------- benchmark


def _random_legal_bids(masks: np.ndarray, random: np.random.Generator) -> np.ndarray:
    return np.where(masks > 0, random.random(masks.shape), -1.0).argmax(axis=1) + 1


def benchmark(games: int = 4096, deck_size: int = MAX_RANK, seed: int = 0, reference_games: int = 1024) -> dict[str, float]:
    """Games per second for the reference and vectorized envs on the arena workload.

    Each round observes and masks both seats, then steps; bids are uniformly random legal
    cards drawn the same vectorized way for both envs, so the timing is environment cost.
    """
    random = np.random.default_rng(seed)
    seeds = random.integers(0, 2**32, size=max(games, reference_games), dtype=np.uint64)

    started = time.perf_counter()
    environments = [GOPSEnvironment(deck_size) for _ in range(reference_games)]
    for environment, game_seed in zip(environments, seeds[:reference_games], strict=True):
        environment.reset(int(game_seed))
    for _ in range(deck_size):
        np.stack([environment.observe(0) for environment in environments])
        np.stack([environment.observe(1) for environment in environments])
        masks_zero = np.stack([environment.legal_mask(0) for environment in environments])
        masks_one = np.stack([environment.legal_mask(1) for environment in environments])
        bids_zero, bids_one = _random_legal_bids(masks_zero, random), _random_legal_bids(masks_one, random)
        for environment, bid_zero, bid_one in zip(environments, bids_zero, bids_one, strict=True):
            environment.step(int(bid_zero), int(bid_one))
    reference_rate = reference_games / (time.perf_counter() - started)

    started = time.perf_counter()
    vector = VectorGOPSEnvironment(deck_size)
    vector.reset(seeds[:games])
    for _ in range(deck_size):
        vector.observe(0)
        vector.observe(1)
        bids_zero = _random_legal_bids(vector.legal_mask(0), random)
        bids_one = _random_legal_bids(vector.legal_mask(1), random)
        vector.step(bids_zero, bids_one)
    vector_rate = games / (time.perf_counter() - started)
    return {"referenceGamesPerSecond": reference_rate, "vectorGamesPerSecond": vector_rate, "speedup": vector_rate / reference_rate}
