from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Literal

import numpy as np

MAX_RANK = 13
# Observation versions. v1 (56 features) is what the shipped v1 models use; v2 (60) appends
# score difference, points in play, pot share and points needed to clinch. v3 (72, plan 6.7, open
# hand) appends the face-down prizes in the order they will be revealed: slot i is the prize i + 1
# rounds after the current one, divided by the deck size (0 past the end of the deal). Only
# open-hand models read v3; in a standard game the order is hidden. Keep in sync with
# web/src/game/observation.ts and contracts/fixtures/observation-v2.json and open-hand.json.
OBSERVATION_SIZES = {1: 56, 2: 60, 3: 72}
LATEST_OBSERVATION_VERSION = 3
# Upcoming prizes in a v3 observation (every face-down prize of a 13-card deal).
ORDER_SLOTS = 12
OBSERVATION_SIZE = OBSERVATION_SIZES[1]


def observation_size(version: int) -> int:
    if version not in OBSERVATION_SIZES:
        raise ValueError(f"Unknown observation version {version}; supported: {sorted(OBSERVATION_SIZES)}")
    return OBSERVATION_SIZES[version]


def observation_version_for_size(size: int) -> int:
    for version, known in OBSERVATION_SIZES.items():
        if known == size:
            return version
    raise ValueError(f"No observation version has {size} features")


def clinch_need(own: int, opponent: int, in_play: int) -> int:
    """Fewest further points that guarantee ``own`` finishes strictly ahead (0 once clinched).

    With x more points the opponent can still reach at most ``opponent + in_play - x``, so we need
    ``own + x > opponent + in_play - x``. A value above ``in_play`` means clinching is impossible.
    """
    return max(0, (opponent + in_play - own) // 2 + 1)


# What happens to a tied prize (plan 6.7). "carry": it joins the next prize, and whoever wins that
# round takes both (the standard rule). "discard": nobody scores it. Keep in sync with
# web/src/game/engine.ts (``TieRule``).
TIE_RULES = ("carry", "discard")


def check_ties(ties: str) -> str:
    if ties not in TIE_RULES:
        raise ValueError(f"Unknown tie rule '{ties}'; expected one of {', '.join(TIE_RULES)}")
    return ties


# Whether the prize order is known (plan 6.7, open hand): "hidden", the standard game, or "open",
# where the whole prize deck is dealt face up before round 1. The rules are the same; only what the
# players know differs, so an open-hand bot reads a v3 observation. Keep in sync with
# web/src/game/engine.ts (``PrizeOrder``).
PRIZE_ORDERS = ("hidden", "open")


def check_order(order: str) -> str:
    if order not in PRIZE_ORDERS:
        raise ValueError(f"Unknown prize order '{order}'; expected one of {', '.join(PRIZE_ORDERS)}")
    return order


def order_version(order: str) -> int:
    """The observation version a value network for games with this prize order reads."""
    return 3 if check_order(order) == "open" else 2


Player = Literal[0, 1]


class Mulberry32:
    """The same seeded generator used by the TypeScript rules engine."""

    def __init__(self, seed: int):
        self.value = seed & 0xFFFFFFFF

    def random(self) -> float:
        self.value = (self.value + 0x6D2B79F5) & 0xFFFFFFFF
        value = self.value
        value = ((value ^ (value >> 15)) * (value | 1)) & 0xFFFFFFFF
        value ^= (value + (((value ^ (value >> 7)) * (value | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF
        value &= 0xFFFFFFFF
        return ((value ^ (value >> 14)) & 0xFFFFFFFF) / 4294967296


def shuffled_prizes(seed: int, deck_size: int = MAX_RANK) -> list[int]:
    random = Mulberry32(seed)
    prizes = list(range(1, deck_size + 1))
    for index in range(len(prizes) - 1, 0, -1):
        swap_index = int(random.random() * (index + 1))
        prizes[index], prizes[swap_index] = prizes[swap_index], prizes[index]
    return prizes


@dataclass(frozen=True)
class RoundTransition:
    round_number: int
    prize: int
    pot_value: int
    bids: tuple[int, int]
    winner: int | None
    awarded: int
    carried_after: int
    scores: tuple[int, int]


@dataclass(frozen=True)
class GameState:
    seed: int
    deck_size: int
    round_number: int
    remaining_bids: tuple[tuple[int, ...], tuple[int, ...]]
    remaining_prizes: tuple[int, ...]
    revealed_prizes: tuple[int, ...]
    current_prize: int | None
    carried_pot: int
    scores: tuple[int, int]
    history: tuple[RoundTransition, ...]
    complete: bool


class GOPSEnvironment:
    def __init__(self, deck_size: int = MAX_RANK, ties: str = "carry"):
        if not 2 <= deck_size <= MAX_RANK:
            raise ValueError("deck_size must be between 2 and 13")
        self.deck_size = deck_size
        self.ties = check_ties(ties)
        self.state: GameState | None = None

    @property
    def maximum_score(self) -> int:
        return self.deck_size * (self.deck_size + 1) // 2

    def reset(self, seed: int) -> GameState:
        prizes = shuffled_prizes(seed, self.deck_size)
        cards = tuple(range(1, self.deck_size + 1))
        self.state = GameState(
            seed=seed & 0xFFFFFFFF,
            deck_size=self.deck_size,
            round_number=1,
            remaining_bids=(cards, cards),
            remaining_prizes=tuple(prizes[1:]),
            revealed_prizes=(prizes[0],),
            current_prize=prizes[0],
            carried_pot=0,
            scores=(0, 0),
            history=(),
            complete=False,
        )
        return self.state

    def legal_mask(self, player: Player) -> np.ndarray:
        state = self._require_state()
        result = np.zeros(MAX_RANK, dtype=np.float32)
        result[np.asarray(state.remaining_bids[player], dtype=np.int64) - 1] = 1.0
        return result

    def observe(self, player: Player, version: int = 1) -> np.ndarray:
        state = self._require_state()
        if state.complete or state.current_prize is None:
            raise RuntimeError("Cannot observe a completed game")
        opponent: Player = 1 if player == 0 else 0

        def mask(values: tuple[int, ...]) -> np.ndarray:
            result = np.zeros(MAX_RANK, dtype=np.float32)
            if values:
                result[np.asarray(values, dtype=np.int64) - 1] = 1.0
            return result

        current = np.zeros(MAX_RANK, dtype=np.float32)
        current[state.current_prize - 1] = 1.0
        denominator = float(self.maximum_score)
        round_denominator = float(max(1, self.deck_size - 1))
        extra = np.zeros(0, dtype=np.float32)
        size = observation_size(version)
        if size > OBSERVATION_SIZES[1]:
            own, rival = state.scores[player], state.scores[opponent]
            # Every point still to be won: the pot and the face-down prizes. Under the standard rule
            # that is the maximum score minus both scores; discarded ties are gone for good.
            in_play = state.carried_pot + state.current_prize + sum(state.remaining_prizes)
            extra = np.asarray(
                [
                    (own - rival) / denominator,
                    in_play / denominator,
                    (state.carried_pot + state.current_prize) / in_play,
                    clinch_need(own, rival, in_play) / denominator,
                ],
                dtype=np.float32,
            )
        if size > OBSERVATION_SIZES[2]:
            upcoming = np.zeros(ORDER_SLOTS, dtype=np.float32)
            upcoming[: len(state.remaining_prizes)] = np.asarray(state.remaining_prizes, dtype=np.float64) / self.deck_size
            extra = np.concatenate((extra, upcoming))
        return np.concatenate(
            (
                mask(state.remaining_bids[player]),
                mask(state.remaining_bids[opponent]),
                mask(state.remaining_prizes),
                current,
                np.asarray(
                    [
                        state.carried_pot / denominator,
                        state.scores[player] / denominator,
                        state.scores[opponent] / denominator,
                        (state.round_number - 1) / round_denominator,
                    ],
                    dtype=np.float32,
                ),
                extra,
            ),
            dtype=np.float32,
        )

    def step(self, bid_player_zero: int, bid_player_one: int) -> GameState:
        state = self._require_state()
        if state.complete or state.current_prize is None:
            raise RuntimeError("This game is already complete")
        bids = (int(bid_player_zero), int(bid_player_one))
        for player, bid in enumerate(bids):
            if bid not in state.remaining_bids[player]:
                raise ValueError(f"Bid {bid} is not available for player {player}")

        remaining = tuple(
            tuple(card for card in state.remaining_bids[player] if card != bids[player])
            for player in (0, 1)
        )
        pot_value = state.carried_pot + state.current_prize
        winner = None if bids[0] == bids[1] else (0 if bids[0] > bids[1] else 1)
        scores = list(state.scores)
        if winner is not None:
            scores[winner] += pot_value
        carried_after = pot_value if winner is None and self.ties == "carry" else 0
        transition = RoundTransition(
            round_number=state.round_number,
            prize=state.current_prize,
            pot_value=pot_value,
            bids=bids,
            winner=winner,
            awarded=0 if winner is None else pot_value,
            carried_after=carried_after,
            scores=(scores[0], scores[1]),
        )
        complete = state.round_number == self.deck_size
        if complete:
            self.state = replace(
                state,
                remaining_bids=remaining,
                remaining_prizes=(),
                current_prize=None,
                carried_pot=carried_after,
                scores=(scores[0], scores[1]),
                history=(*state.history, transition),
                complete=True,
            )
        else:
            next_prize = state.remaining_prizes[0]
            self.state = replace(
                state,
                round_number=state.round_number + 1,
                remaining_bids=remaining,
                remaining_prizes=state.remaining_prizes[1:],
                revealed_prizes=(*state.revealed_prizes, next_prize),
                current_prize=next_prize,
                carried_pot=carried_after,
                scores=(scores[0], scores[1]),
                history=(*state.history, transition),
            )
        return self.state

    def reward(self, player: Player) -> float:
        state = self._require_state()
        if not state.complete:
            return 0.0
        opponent = 1 if player == 0 else 0
        return (state.scores[player] - state.scores[opponent]) / self.maximum_score

    def _require_state(self) -> GameState:
        if self.state is None:
            raise RuntimeError("Call reset before using the environment")
        return self.state

