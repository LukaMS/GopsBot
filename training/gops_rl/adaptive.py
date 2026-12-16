"""Echo, the adaptive rival, in Python (plan 6.11): the twin of ``web/src/bot/adaptive.ts``.

Echo (plan 6.5) is the Expert (``exploit.py``) starting each match from what it learned about the
player in earlier matches. Two things carry over, both learned from the player's own bids in the
latest ``PROFILE_MATCHES`` matches (each match back counting ``PROFILE_DECAY`` times less):

1. the Expert's own hypotheses, scored by weighted log-likelihood, become the next match's prior
   (the equilibrium hypothesis keeps its share of the file's prior);
2. four kernel "habit" hypotheses predict bids from similar past positions. They are scored
   prequentially (each bid by the estimate built from the bids before it), and they also learn
   the bids of the match in progress, which they forget at the next match.

The learned prior keeps ``FLOOR`` of the file's prior. The per-match risk budget is the Expert's.

The browser is the reference: ``contracts/fixtures/adaptive-parity.json`` pins this twin to it
(the profile learned from a history, and whole matches of Echo replayed round by round).

This module exists to probe Echo: can a player teach it a habit over a run of matches, then punish
the model it learned? ``teach`` plays a habit against Echo while Echo learns, ``echo:<history.json>``
(``league_eval.parse_agent_spec``) is Echo frozen after such a history, for the best-response probe,
and ``echo_runs`` plays whole runs (teach, then punish) against Echo and the Expert on the same deals.
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Sequence

import numpy as np

from .exploit import ExploitingSearchAgent, Hypothesis, OpponentModel

MAX_RANK = 13
TOTAL_POINTS = MAX_RANK * (MAX_RANK + 1) // 2

# As in web/src/game/habits.ts.
PROFILE_MATCHES = 50
PROFILE_DECAY = 0.95

# As in web/src/bot/adaptive.ts.
CARRY_WIDTH = 3.0
SMOOTHING = 1.0
NEGLIGIBLE = 1e-4
HABIT_PRIOR = 0.05
FLOOR = 0.1

DEFAULT_ECHO_MODEL = Path("web/public/models/expert-v2.gmlp")


@dataclass(frozen=True)
class HabitShape:
    name: str
    kind: str  # "face" or "rank"
    context: float  # kernel width over the position: the prize (face) or its place among the prizes left, 0-1 (rank)
    target: float  # kernel width over the bid: bid minus prize (face) or its place in the hand, 0-1 (rank)


HABITS = (
    HabitShape("face-sharp", "face", 0.5, 0.5),
    HabitShape("face-broad", "face", 1.5, 1.0),
    HabitShape("rank-sharp", "rank", 0.04, 0.04),
    HabitShape("rank-broad", "rank", 0.12, 0.1),
)


@dataclass(frozen=True)
class BidContext:
    """What the rival could see when bidding: ascending cards, the prize, the carried pot, the face-down prizes (ascending)."""

    rival_cards: tuple[int, ...]
    prize: int
    carried: int
    unrevealed: tuple[int, ...]


@dataclass(frozen=True)
class PlayerBid:
    """One of the player's bids with what they could see (``PlayerBid`` in ``habits.ts``)."""

    context: BidContext
    bid: int
    weight: float


@dataclass(frozen=True)
class MatchRecord:
    """A finished match: the prize order and every round's bids as (player, Echo)."""

    prizes: tuple[int, ...]
    bids: tuple[tuple[int, int], ...]

    def to_json(self) -> dict:
        return {"prizes": list(self.prizes), "bids": [list(pair) for pair in self.bids]}

    @classmethod
    def from_json(cls, data: dict) -> "MatchRecord":
        return cls(tuple(int(p) for p in data["prizes"]), tuple((int(a), int(b)) for a, b in data["bids"]))


def match_bids(record: MatchRecord, weight: float) -> list[PlayerBid]:
    """The player's informative bids in one match: not the forced last card, nor rounds after a clinch.

    Raises ``ValueError`` for an illegal record (``playerBids`` skips those).
    """
    hands = [set(range(1, MAX_RANK + 1)), set(range(1, MAX_RANK + 1))]
    scores = [0, 0]
    carried = 0
    result = []
    for round_index, (player, echo) in enumerate(record.bids):
        if round_index >= len(record.prizes):
            break
        if player not in hands[0] or echo not in hands[1]:
            raise ValueError("Illegal bid in the record")
        prize = record.prizes[round_index]
        left = TOTAL_POINTS - scores[0] - scores[1]
        if len(hands[0]) > 1 and abs(scores[0] - scores[1]) <= left:
            context = BidContext(tuple(sorted(hands[0])), prize, carried, tuple(sorted(record.prizes[round_index + 1 :])))
            result.append(PlayerBid(context, player, weight))
        hands[0].discard(player)
        hands[1].discard(echo)
        pot = carried + prize
        carried = 0
        if player > echo:
            scores[0] += pot
        elif echo > player:
            scores[1] += pot
        else:
            carried = pot
    return result


def player_bids(matches: Sequence[MatchRecord]) -> list[PlayerBid]:
    """The bids Echo studies (``playerBids``): the latest ``PROFILE_MATCHES`` matches, given newest first, returned oldest first."""
    usable = [match for match in matches if match.bids][:PROFILE_MATCHES]
    result: list[PlayerBid] = []
    for age in range(len(usable) - 1, -1, -1):
        try:
            result += match_bids(usable[age], PROFILE_DECAY**age)
        except ValueError:
            continue
    return result


def _coordinates(kind: str, context: BidContext) -> tuple[float, np.ndarray]:
    cards = np.asarray(context.rival_cards, dtype=np.float64)
    if kind == "face":
        return float(context.prize), cards - context.prize
    span = max(len(cards) - 1, 1)
    below = sum(1 for prize in context.unrevealed if prize < context.prize)
    return below / span, np.arange(len(cards), dtype=np.float64) / span


class HabitHypothesis:
    """One habit estimate: earlier bids kept as (context, carried, bid target, weight).

    Points added before ``settle`` are history; later ones belong to the match in progress, and
    ``reset`` drops them. ``fork`` shares the history with a copy that has its own match points.
    """

    def __init__(self, shape: HabitShape):
        self.shape = shape
        self._points: list[tuple[float, float, float, float]] = []
        self._history = np.zeros((0, 4))
        self._match: list[tuple[float, float, float, float]] = []

    @property
    def size(self) -> int:
        return len(self._history) + len(self._points) + len(self._match)

    def _arrays(self) -> np.ndarray:
        if self._points:
            self._history = np.concatenate([self._history, np.asarray(self._points, dtype=np.float64)])
            self._points = []
        if not self._match:
            return self._history
        return np.concatenate([self._history, np.asarray(self._match, dtype=np.float64)])

    def predict(self, context: BidContext) -> np.ndarray:
        count = len(context.rival_cards)
        x, targets = _coordinates(self.shape.kind, context)
        points = self._arrays()
        result = np.zeros(count)
        mass = 0.0
        if len(points):
            context_scale = -0.5 / (self.shape.context * self.shape.context)
            target_scale = -0.5 / (self.shape.target * self.shape.target)
            carry_scale = -0.5 / (CARRY_WIDTH * CARRY_WIDTH)
            dx = points[:, 0] - x
            dc = points[:, 1] - context.carried
            strength = points[:, 3] * np.exp(context_scale * dx * dx + carry_scale * dc * dc)
            keep = strength >= NEGLIGIBLE
            if keep.any():
                strength = strength[keep]
                dt = targets[None, :] - points[keep, 2][:, None]
                share = np.exp(target_scale * dt * dt)
                total = share.sum(axis=1)
                valid = total > 0
                result = ((strength[valid, None] * share[valid]) / total[valid, None]).sum(axis=0)
                mass = float(strength[valid].sum())
        return (result + SMOOTHING / count) / (mass + SMOOTHING)

    def add(self, context: BidContext, card: int, weight: float) -> None:
        if card not in context.rival_cards:
            raise ValueError("The bid is not in the hand.")
        x, targets = _coordinates(self.shape.kind, context)
        point = (x, float(context.carried), float(targets[context.rival_cards.index(card)]), float(weight))
        (self._match if self._settled else self._points).append(point)

    _settled = False

    def settle(self) -> None:
        """Everything added so far is history."""
        self._arrays()
        self._settled = True

    def reset(self) -> None:
        self._match = []

    def fork(self) -> "HabitHypothesis":
        twin = HabitHypothesis(self.shape)
        twin._history = self._arrays()
        twin._settled = self._settled
        return twin


class PlayerProfile:
    """What Echo knows about the player: priors for the next match and the habits (``PlayerProfile`` in ``adaptive.ts``)."""

    def __init__(self, hypotheses: Sequence[Hypothesis], lapse: float, history: Sequence[PlayerBid]):
        file = OpponentModel(list(hypotheses), lapse)
        habits = [HabitHypothesis(shape) for shape in HABITS]
        count = len(hypotheses)
        evidence = np.zeros(count + len(habits))
        for bid in history:
            context = bid.context
            cards = len(context.rival_cards)
            if bid.bid not in context.rival_cards or cards < 2:
                continue
            index = context.rival_cards.index(bid.bid)
            prize_rank = 1 + sum(1 for prize in context.unrevealed if prize < context.prize)
            predictions = file.predict(
                np.asarray([context.rival_cards]),
                np.asarray([context.prize], dtype=np.float64),
                np.asarray([context.carried], dtype=np.float64),
                np.asarray([prize_rank]),
                np.full((1, cards), 1.0 / cards),
            )[0]
            evidence[:count] += bid.weight * np.log(predictions[:, index])
            for offset, habit in enumerate(habits):
                # Scored before it learns this bid, with the same lapse the match model will add.
                chance = (1 - lapse) * habit.predict(context)[index] + lapse / cards
                evidence[count + offset] += bid.weight * math.log(chance)
                habit.add(context, bid.bid, bid.weight)
        for habit in habits:
            habit.settle()

        file_priors = np.asarray([hypothesis.prior for hypothesis in hypotheses], dtype=np.float64)
        learnable = np.asarray([hypothesis.kind != "equilibrium" for hypothesis in hypotheses] + [True] * len(habits))
        base = np.concatenate([file_priors / file_priors.sum(), np.full(len(habits), HABIT_PRIOR)])
        logits = np.where(learnable, np.log(base) + evidence, -np.inf)
        posterior = np.where(learnable, np.exp(logits - logits[learnable].max()), 0.0)
        base_total = base[learnable].sum()
        free = 1 - base[~learnable].sum()
        mixed = (1 - FLOOR) * (posterior / posterior.sum()) + FLOOR * (base / base_total)
        self.priors = np.where(learnable, np.maximum(free * mixed, 1e-12), base)
        evidence[:count][~learnable[:count]] = np.nan
        self.evidence = evidence
        self.habits = habits
        self.bids = len(history)

    def fresh_habits(self) -> list[HabitHypothesis]:
        """Habits for one game: this profile's history, and no bids from a match yet."""
        return [habit.fork() for habit in self.habits]


def _contexts(rival_cards: np.ndarray, prize: np.ndarray, carried: np.ndarray, unrevealed: np.ndarray) -> list[BidContext]:
    return [
        BidContext(
            tuple(int(card) for card in rival_cards[game]),
            int(prize[game]),
            int(carried[game]),
            tuple(int(card) + 1 for card in np.nonzero(unrevealed[game])[0]),
        )
        for game in range(rival_cards.shape[0])
    ]


class AdaptiveOpponentModel(OpponentModel):
    """The Expert's opponent model plus Echo's habits, with a learned prior for each game of a batch.

    ``profiles`` has one entry per game, or a single profile that every game shares.
    """

    def __init__(self, hypotheses: list[Hypothesis], lapse: float, profiles: Sequence[PlayerProfile]):
        super().__init__(hypotheses, lapse)
        if not profiles:
            raise ValueError("An adaptive model needs at least one profile")
        self.profiles = list(profiles)
        self.log_prior = np.stack([np.log(profile.priors / profile.priors.sum()) for profile in self.profiles])
        self.habits: list[list[HabitHypothesis]] = []
        self.contexts: list[BidContext] = []
        self.fresh = True

    def _profile(self, game: int) -> PlayerProfile:
        return self.profiles[game] if len(self.profiles) > 1 else self.profiles[0]

    def reset(self, games: int) -> None:
        if len(self.profiles) > 1 and games != len(self.profiles):
            raise ValueError(f"The model has {len(self.profiles)} profiles but the batch has {games} games")
        self.log_likelihood = np.zeros((games, self.log_prior.shape[1]))
        self.habits = [self._profile(game).fresh_habits() for game in range(games)]
        self.fresh = True

    def predict(self, rival_cards, prize, carried, prize_rank, equilibrium, unrevealed=None) -> np.ndarray:
        if unrevealed is None:
            raise ValueError("Echo's habits need the face-down prizes")
        base = super().predict(rival_cards, prize, carried, prize_rank, equilibrium)
        count, cards = rival_cards.shape
        self.contexts = _contexts(rival_cards, prize, carried, unrevealed)
        extras = np.asarray([[habit.predict(self.contexts[game]) for habit in self.habits[game]] for game in range(count)])
        extras = (1 - self.lapse) * extras + self.lapse / cards
        return np.concatenate([base, extras], axis=1)

    def learn_bids(self, contexts: Sequence[BidContext], cards: np.ndarray) -> None:
        """This match's bids, for the habits (``PlayerProfile.observe``)."""
        for game, context in enumerate(contexts):
            if len(context.rival_cards) < 2:
                continue
            for habit in self.habits[game]:
                habit.add(context, int(cards[game]), 1.0)


class AdaptiveSearchAgent(ExploitingSearchAgent):
    """Echo: the Expert, starting each match from a model of the player learned from earlier matches.

    ``learn`` takes the player's history: one list of matches (newest first) that every game of a
    batch shares, or one per game (``learn_each``). With no bids it plays exactly as the Expert.
    """

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._file_model = self.opponent_model
        self.profiles: list[PlayerProfile] = []

    def _use(self, profiles: list[PlayerProfile]) -> None:
        file = self._file_model
        self.profiles = profiles
        self.opponent_model = AdaptiveOpponentModel(file.hypotheses, file.lapse, profiles) if profiles else file
        self._round = 0
        self._previous_rival = None

    def profile_for(self, matches: Sequence[MatchRecord]) -> PlayerProfile | None:
        bids = player_bids(matches)
        return PlayerProfile(self._file_model.hypotheses, self._file_model.lapse, bids) if bids else None

    def learn(self, matches: Sequence[MatchRecord]) -> PlayerProfile | None:
        profile = self.profile_for(matches)
        self._use([profile] if profile else [])
        return profile

    def learn_each(self, histories: Sequence[Sequence[MatchRecord]]) -> list[PlayerProfile | None]:
        """One history per game of the next batch. Either every game has bids to learn from or none does."""
        profiles = [self.profile_for(matches) for matches in histories]
        known = [profile for profile in profiles if profile is not None]
        if known and len(known) != len(profiles):
            raise ValueError("Either every game's history has bids or none does")
        self._use(known)
        return profiles

    def _follow(self, observations: np.ndarray, round_number: int) -> None:
        model = self.opponent_model
        if not isinstance(model, AdaptiveOpponentModel):
            super()._follow(observations, round_number)
            return
        previous, contexts = self._previous_rival, model.contexts
        model.fresh = False
        super()._follow(observations, round_number)
        if model.fresh or previous is None:
            return
        played = previous & ~(observations[:, 13:26] > 0)
        model.learn_bids(contexts, played.argmax(axis=1) + 1)


def load_echo(path: Path = DEFAULT_ECHO_MODEL, seed: int = 0, name: str = "echo") -> AdaptiveSearchAgent:
    """Echo on an Expert tier file, with nothing learned yet."""
    from .tiers import load_tier

    agent = load_tier(Path(path), seed, name, expert_class=AdaptiveSearchAgent)
    if not isinstance(agent, AdaptiveSearchAgent):
        raise ValueError(f"{path} is not an Expert file")
    return agent


def write_history(path: Path, model: Path, matches: Sequence[MatchRecord], **extra) -> None:
    """A history file for ``echo:<file>``: the Expert file and the player's matches, newest first."""
    payload = {"schemaVersion": 1, "model": Path(model).as_posix(), **extra, "matches": [match.to_json() for match in matches]}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes((json.dumps(payload, indent=1) + "\n").encode("utf-8"))


def read_history(path: Path) -> tuple[Path, list[MatchRecord]]:
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    return Path(payload["model"]), [MatchRecord.from_json(match) for match in payload["matches"]]


def echo_from_history(path: Path, seed: int = 0, name: str | None = None) -> AdaptiveSearchAgent:
    """Echo after the history in ``path`` (``echo:<path>``), frozen: it learns within each match but not across them."""
    model, matches = read_history(path)
    agent = load_echo(model, seed, name or f"echo:{Path(path).parent.name or Path(path).stem}")
    agent.learn(matches)
    return agent
