"""Exact solutions of small-deck GOPS, and the exact exploitability of any policy.

GOPS is zero-sum with simultaneous bids and a chance move (the prize reveal) each round, but
nothing is hidden: both hands, the prizes left, the pot and the scores are public. So it can be
solved by backward induction. After each reveal the two bids form a small matrix game whose
entries are the values of the next positions, and each matrix game is solved as a linear
program. That is cheap for small decks (up to about 6-7 cards).

- ``ExactSolver`` computes equilibrium values and strategies. The game is symmetric, so a fresh
  game is worth exactly 0 under every reward kind.
- ``ExactSolverAgent`` plays the equilibrium strategy: an unexploitable baseline.
- ``best_response`` computes exactly how well the best counter-strategy does against a fixed
  policy. Because a fresh game is worth 0, that value *is* the policy's exploitability.

Values use the training rewards (``vector_env.shape_reward``): ``win_loss`` is +1/0/-1, so a
best-response value of 0.4 means the counter-strategy wins 40 points more often than it loses.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field

import numpy as np

from .agents import Agent, action_probabilities
from .agents import reseed
from .arena import observation_version, play_matchup
import itertools

from .environment import MAX_RANK, check_order, check_ties
from .vector_env import REWARD_KINDS, BatchState, VectorGOPSEnvironment, shape_reward

_EPSILON = 1e-12
# Ratio-test entries at or below this are round-off, not pivots. Two equal rows of a payoff (common
# in endgames) leave one tableau row at noise level, and pivoting on a 1e-12 entry wrecks the
# tableau (plan 2.2 found one such game in about 100k).
_PIVOT_EPSILON = 1e-9
# The tie-break the search bot's exact endgame uses (see ``ExactSolver``): worth at most 0.002 of win/loss value.
ENDGAME_TIEBREAK = 1e-3
_BITS = 1 << np.arange(MAX_RANK, dtype=np.int64)


# --------------------------------------------------------------------------- matrix games


def solve_matrix_game(payoff: np.ndarray) -> tuple[float, np.ndarray, np.ndarray]:
    """Solve a zero-sum matrix game for the row player, who maximizes.

    Returns ``(value, row_strategy, column_strategy)``. A pure saddle point is returned directly;
    otherwise the column player's LP (max sum y subject to A y <= 1, y >= 0, with A the payoff
    shifted to be positive) is solved by tableau simplex with Bland's rule, and the row
    strategy is read from the duals. If round-off still breaks the simplex, regret matching
    gives an approximate equilibrium instead (as the browser's port does).
    """
    matrix = np.asarray(payoff, dtype=np.float64)
    if matrix.ndim != 2 or matrix.size == 0:
        raise ValueError("The payoff must be a non-empty 2-D matrix")
    rows, columns = matrix.shape
    if rows <= SMALL_GAME and columns <= SMALL_GAME and np.isfinite(matrix).all():
        solution = solve_small_game(matrix.tolist())
        if solution is None:
            return regret_matching(matrix)
        value, row_strategy, column_strategy = solution
        return value, np.asarray(row_strategy), np.asarray(column_strategy)
    return _solve_matrix_game_numpy(matrix)


def _solve_matrix_game_numpy(matrix: np.ndarray) -> tuple[float, np.ndarray, np.ndarray]:
    """The NumPy simplex behind ``solve_matrix_game``, for games bigger than ``SMALL_GAME``."""
    rows, columns = matrix.shape
    row_minima, column_maxima = matrix.min(axis=1), matrix.max(axis=0)
    lower, upper = row_minima.max(), column_maxima.min()
    if upper - lower <= 1e-12:
        row_strategy, column_strategy = np.zeros(rows), np.zeros(columns)
        row_strategy[row_minima.argmax()] = 1.0
        column_strategy[column_maxima.argmin()] = 1.0
        return float(lower), row_strategy, column_strategy

    shift = 1.0 - matrix.min()
    tableau = np.zeros((rows + 1, columns + rows + 1))
    tableau[:rows, :columns] = matrix + shift
    tableau[:rows, columns : columns + rows] = np.eye(rows)
    tableau[:rows, -1] = 1.0
    tableau[rows, :columns] = -1.0
    basis = list(range(columns, columns + rows))
    for _ in range(1000):
        entering = next((index for index in range(columns + rows) if tableau[rows, index] < -_EPSILON), None)
        if entering is None:
            break
        best_ratio, leaving = np.inf, -1
        for row in range(rows):
            if tableau[row, entering] > _PIVOT_EPSILON:
                ratio = max(tableau[row, -1], 0.0) / tableau[row, entering]
                if ratio < best_ratio - _EPSILON or (abs(ratio - best_ratio) <= _EPSILON and basis[row] < basis[leaving]):
                    best_ratio, leaving = ratio, row
        if leaving < 0:
            return regret_matching(matrix)
        pivot = tableau[leaving] / tableau[leaving, entering]
        tableau -= np.outer(tableau[:, entering], pivot)
        tableau[leaving] = pivot
        basis[leaving] = entering
    else:  # Bland's rule terminates in exact arithmetic; round-off can still make it cycle
        return regret_matching(matrix)

    total = tableau[rows, -1]
    column_strategy = np.zeros(columns)
    for row, variable in enumerate(basis):
        if variable < columns:
            column_strategy[variable] = tableau[row, -1]
    row_strategy = np.maximum(tableau[rows, columns : columns + rows], 0.0)
    column_strategy = np.maximum(column_strategy, 0.0)
    row_sum, column_sum = row_strategy.sum(), column_strategy.sum()
    if not (total > 0 and row_sum > 0 and column_sum > 0):
        return regret_matching(matrix)
    return 1.0 / total - shift, row_strategy / row_sum, column_strategy / column_sum


# Games up to this size per side are solved in plain Python (plan 2.7): the exact endgame solves about
# a thousand 2x2 to 5x5 games per match, where NumPy's per-call overhead costs more than the arithmetic.
SMALL_GAME = 7


def solve_small_game(matrix: list[list[float]]) -> tuple[float, list[float], list[float]] | None:
    """``solve_matrix_game`` on a small game given as nested lists, without NumPy.

    The same saddle check, tableau and pivots in the same order, so the result is bit for bit the
    NumPy path's (a test checks this on many random and degenerate games). Sums run left to right,
    as NumPy's do below 8 elements. Returns ``None`` where the NumPy path would fall back to
    regret matching.
    """
    rows, columns = len(matrix), len(matrix[0])
    row_minima = [min(row) for row in matrix]
    column_maxima = [max(column) for column in zip(*matrix)]
    lower, upper = max(row_minima), min(column_maxima)
    if upper - lower <= 1e-12:
        row_strategy, column_strategy = [0.0] * rows, [0.0] * columns
        row_strategy[row_minima.index(lower)] = 1.0
        column_strategy[column_maxima.index(upper)] = 1.0
        return float(lower), row_strategy, column_strategy

    shift = 1.0 - min(row_minima)
    tableau = []
    for index, row in enumerate(matrix):
        line = [value + shift for value in row] + [0.0] * rows + [1.0]
        line[columns + index] = 1.0
        tableau.append(line)
    tableau.append([-1.0] * columns + [0.0] * (rows + 1))
    variables = columns + rows
    basis = list(range(columns, variables))
    for _ in range(1000):
        objective = tableau[rows]
        entering = next((index for index in range(variables) if objective[index] < -_EPSILON), None)
        if entering is None:
            break
        best_ratio, leaving = np.inf, -1
        for row in range(rows):
            entry = tableau[row][entering]
            if entry > _PIVOT_EPSILON:
                ratio = max(tableau[row][-1], 0.0) / entry
                if ratio < best_ratio - _EPSILON or (abs(ratio - best_ratio) <= _EPSILON and basis[row] < basis[leaving]):
                    best_ratio, leaving = ratio, row
        if leaving < 0:
            return None
        divisor = tableau[leaving][entering]
        pivot = [value / divisor for value in tableau[leaving]]
        for row, line in enumerate(tableau):
            if row != leaving:
                factor = line[entering]
                tableau[row] = [value - factor * step for value, step in zip(line, pivot)]
        tableau[leaving] = pivot
        basis[leaving] = entering
    else:
        return None

    total = tableau[rows][-1]
    column_strategy = [0.0] * columns
    for row, variable in enumerate(basis):
        if variable < columns:
            column_strategy[variable] = tableau[row][-1]
    row_strategy = [max(value, 0.0) for value in tableau[rows][columns:variables]]
    column_strategy = [max(value, 0.0) for value in column_strategy]
    row_sum = column_sum = 0.0
    for value in row_strategy:
        row_sum += value
    for value in column_strategy:
        column_sum += value
    if not (total > 0 and row_sum > 0 and column_sum > 0):
        return None
    return 1.0 / total - shift, [value / row_sum for value in row_strategy], [value / column_sum for value in column_strategy]


def regret_matching(payoff: np.ndarray, iterations: int = 5000) -> tuple[float, np.ndarray, np.ndarray]:
    """Regret matching+ in self-play with linearly weighted averages: the fallback when the simplex
    fails. A port of ``regretMatching`` in ``web/src/bot/matrixGame.ts``; about 1e-3 from an
    equilibrium on 13x13 games after 5,000 iterations."""
    matrix = np.asarray(payoff, dtype=np.float64)
    rows, columns = matrix.shape
    row_regret, column_regret = np.zeros(rows), np.zeros(columns)
    row_average, column_average = np.zeros(rows), np.zeros(columns)

    def normalize(regret: np.ndarray) -> np.ndarray:
        total = regret.sum()
        return regret / total if total > 0 else np.full(regret.shape, 1.0 / regret.size)

    for iteration in range(1, iterations + 1):
        row_strategy, column_strategy = normalize(row_regret), normalize(column_regret)
        row_payoff = matrix @ column_strategy
        column_payoff = -(row_strategy @ matrix)
        row_regret = np.maximum(0.0, row_regret + row_payoff - row_payoff @ row_strategy)
        column_regret = np.maximum(0.0, column_regret + column_payoff - column_payoff @ column_strategy)
        row_average += iteration * row_strategy
        column_average += iteration * column_strategy
    row_average /= row_average.sum()
    column_average /= column_average.sum()
    return float(row_average @ matrix @ column_average), row_average, column_average


# --------------------------------------------------------------------------- equilibrium solver


def _cards_of(mask: int) -> tuple[int, ...]:
    return tuple(index + 1 for index in range(MAX_RANK) if mask >> index & 1)


def _without(mask: int, card: int) -> int:
    return mask & ~(1 << (card - 1))


class ExactSolver:
    """Memoized equilibrium values and strategies for one deck size and reward kind.

    Positions are bitmasks (bit ``c - 1`` is card ``c``) from the point of view of the player
    called ``own``; ``margin`` is own score minus opponent score. Two shortcuts keep the state
    space small: bids only matter through comparisons, so both hands are relabelled by rank in
    their union (``canonical``), and under the ``margin`` reward the current margin just adds to
    the value, so it is left out of the memo key.

    ``tiebreak`` adds ``tiebreak * margin / maximum score`` to every final reward. A small value
    (``ENDGAME_TIEBREAK``) makes the solver prefer the bigger margin whenever the win/loss value
    is (nearly) the same, so a bot that has already won or lost keeps playing sensibly instead
    of dumping its lowest cards. It costs at most ``2 * tiebreak`` of win/loss value.
    """

    def __init__(self, deck_size: int, reward: str = "win_loss", canonical: bool = True, tiebreak: float = 0.0, ties: str = "carry"):
        if not 2 <= deck_size <= MAX_RANK:
            raise ValueError("deck_size must be between 2 and 13")
        # Under "discard" (plan 6.7) a tied pot is lost instead of carried.
        self.ties = check_ties(ties)
        self._tie_carries = ties == "carry"
        if reward not in REWARD_KINDS:
            raise ValueError(f"Unknown reward kind '{reward}'; expected one of {', '.join(REWARD_KINDS)}")
        self.deck_size = deck_size
        self.reward = reward
        self.canonical = canonical
        self.tiebreak = float(tiebreak)
        if not 0.0 <= self.tiebreak < 1.0:
            raise ValueError("tiebreak must be in [0, 1)")
        self.maximum_score = deck_size * (deck_size + 1) // 2
        self.full = (1 << deck_size) - 1
        margins = np.arange(-self.maximum_score, self.maximum_score + 1)
        utilities = shape_reward(margins, self.maximum_score, reward)
        if self.tiebreak:
            utilities = utilities + self.tiebreak * (margins / float(self.maximum_score))
        self._utility = dict(zip(margins.tolist(), utilities.tolist(), strict=True))
        self._cards = [_cards_of(mask) for mask in range(self.full + 1)]
        self._sums = [sum(cards) for cards in self._cards]
        self._values: dict[tuple[int, int, int, int, int], float] = {}
        self._games: dict[tuple[int, int, int, int, int], tuple[float, np.ndarray]] = {}
        self._relabelled: dict[tuple[int, int], tuple[int, int]] = {}

    @property
    def positions(self) -> int:
        """Positions (before a reveal) solved so far."""
        return len(self._values)

    @property
    def matrix_games(self) -> int:
        """Matrix games (after a reveal) solved so far."""
        return len(self._games)

    def utility(self, margin: int) -> float:
        return self._utility[margin]

    def clear(self) -> None:
        """Forget every solved position (the memo grows without bound otherwise)."""
        self._values.clear()
        self._games.clear()
        self._relabelled.clear()

    def game_value(self) -> float:
        """The value of a fresh game; 0 by symmetry, which the tests check."""
        return self.value(self.full, self.full, self.full, 0, 0)

    def value(self, own: int, opponent: int, prizes: int, carried: int, margin: int) -> float:
        """Equilibrium value for ``own`` before the next prize (drawn from ``prizes``) is revealed."""
        if own == 0:
            return self._utility[margin]
        offset = 0.0
        if self.reward == "margin":
            offset, margin = self._utility[margin], 0
        elif self.reward == "win_loss" and not self.tiebreak and abs(margin) > self._sums[prizes] + carried:
            return self._utility[margin]
        if own & (own - 1) == 0:
            # One card each: the last bid is forced, so skip the 1x1 matrix game (same value, bit for bit).
            pot = carried + self._sums[prizes]
            return self._utility[margin + pot if own > opponent else margin - pot if own < opponent else margin] + offset
        own, opponent = self._relabel(own, opponent)
        key = (own, opponent, prizes, carried, margin)
        cached = self._values.get(key)
        if cached is None:
            reveals = self._cards[prizes]
            # Left to right, as the TS port adds. (Python's sum() compensates plain floats, so it differs.)
            total = 0.0
            for prize in reveals:
                total += self._solve(own, opponent, _without(prizes, prize), carried + prize, margin)[0]
            cached = self._values[key] = total / len(reveals)
        return cached + offset

    def strategy(self, own: int, opponent: int, prizes: int, pot: int, margin: int) -> tuple[float, dict[int, float]]:
        """After a reveal: the equilibrium value and ``{card: probability}`` over ``own``'s cards.

        ``prizes`` are the prizes still face down and ``pot`` is the carried pot plus the
        revealed prize.
        """
        if own == 0 or opponent == 0 or own.bit_count() != opponent.bit_count():
            raise ValueError("Both hands must hold the same, non-zero number of cards")
        offset = 0.0
        if self.reward == "margin":
            offset, margin = self._utility[margin], 0
        value, probabilities = self._solve(*self._relabel(own, opponent), prizes, pot, margin)
        return value + offset, dict(zip(self._cards[own], probabilities, strict=True))

    def opening(self) -> dict[int, dict[int, float]]:
        """The equilibrium first bid for every possible first prize."""
        return {prize: self.strategy(self.full, self.full, _without(self.full, prize), prize, 0)[1] for prize in range(1, self.deck_size + 1)}

    def _relabel(self, own: int, opponent: int) -> tuple[int, int]:
        if not self.canonical:
            return own, opponent
        key = (own, opponent)
        cached = self._relabelled.get(key)
        if cached is None:
            relabelled_own = relabelled_opponent = 0
            rank = 0
            for index in range(MAX_RANK):
                bit = 1 << index
                if (own | opponent) & bit:
                    if own & bit:
                        relabelled_own |= 1 << rank
                    if opponent & bit:
                        relabelled_opponent |= 1 << rank
                    rank += 1
            cached = self._relabelled[key] = (relabelled_own, relabelled_opponent)
        return cached

    def payoff(self, own: int, opponent: int, prizes: int, pot: int, margin: int) -> np.ndarray:
        """After a reveal: the exact value of every (own bid, opponent bid) pair, rows and columns in
        ascending card order. This is the matrix game that ``strategy`` solves (plan 2.6 plays
        other strategies on it)."""
        if own == 0 or opponent == 0 or own.bit_count() != opponent.bit_count():
            raise ValueError("Both hands must hold the same, non-zero number of cards")
        offset = 0.0
        if self.reward == "margin":
            offset, margin = self._utility[margin], 0
        # Relabelling keeps the order of the cards, so rows and columns still ascend.
        return np.asarray(self._payoff(*self._relabel(own, opponent), prizes, pot, margin)) + offset

    def _payoff(self, own: int, opponent: int, prizes: int, pot: int, margin: int) -> list[list[float]]:
        value, cards = self.value, self._cards
        own_cards, opponent_cards = cards[own], cards[opponent]
        rows = []
        for bid in own_cards:
            own_left = own & ~(1 << (bid - 1))
            row = []
            for rival_bid in opponent_cards:
                opponent_left = opponent & ~(1 << (rival_bid - 1))
                if bid > rival_bid:
                    row.append(value(own_left, opponent_left, prizes, 0, margin + pot))
                elif bid < rival_bid:
                    row.append(value(own_left, opponent_left, prizes, 0, margin - pot))
                else:
                    row.append(value(own_left, opponent_left, prizes, pot if self._tie_carries else 0, margin))
            rows.append(row)
        return rows

    def _solve(self, own: int, opponent: int, prizes: int, pot: int, margin: int) -> tuple[float, list[float]]:
        key = (own, opponent, prizes, pot, margin)
        cached = self._games.get(key)
        if cached is None:
            payoff = self._payoff(own, opponent, prizes, pot, margin)
            solution = solve_small_game(payoff) if len(payoff) <= SMALL_GAME else None
            if solution is None:
                value, row_strategy, _ = solve_matrix_game(np.asarray(payoff))
                solution = (value, row_strategy.tolist(), None)
            cached = self._games[key] = (solution[0], solution[1])
        return cached


class OrderedSolver:
    """Exact equilibrium values and strategies when the prize order is known (plan 6.7, open hand).

    The same game as ``ExactSolver`` but with no chance move: ``order`` is the tuple of face-down
    prizes in the order they will be revealed, so the next prize is ``order[0]``. Hands are
    bitmasks from ``own``'s side, relabelled by rank as in ``ExactSolver``; ``margin`` is own score
    minus opponent score. ``web/src/bot/endgame.ts`` (``OrderedEndgameSolver``) is the TS twin.
    """

    def __init__(self, deck_size: int, reward: str = "win_loss", tiebreak: float = 0.0, ties: str = "carry"):
        self._base = ExactSolver(deck_size, reward, canonical=True, tiebreak=tiebreak, ties=ties)
        self.deck_size, self.reward, self.tiebreak, self.ties = deck_size, reward, self._base.tiebreak, ties
        self.maximum_score = self._base.maximum_score
        self._tie_carries = ties == "carry"
        self._values: dict[tuple, float] = {}
        self._games: dict[tuple, tuple[float, list[float]]] = {}

    @property
    def matrix_games(self) -> int:
        return len(self._games)

    def utility(self, margin: int) -> float:
        return self._base.utility(margin)

    def clear(self) -> None:
        self._values.clear()
        self._games.clear()
        self._base.clear()

    def value(self, own: int, opponent: int, order: tuple[int, ...], carried: int, margin: int) -> float:
        """Equilibrium value for ``own`` before ``order[0]`` is revealed."""
        if own == 0:
            return self.utility(margin)
        offset = 0.0
        if self.reward == "margin":
            offset, margin = self.utility(margin), 0
        elif self.reward == "win_loss" and not self.tiebreak and abs(margin) > sum(order) + carried:
            return self.utility(margin)
        if own & (own - 1) == 0:
            pot = carried + order[0]
            return self.utility(margin + pot if own > opponent else margin - pot if own < opponent else margin) + offset
        own, opponent = self._base._relabel(own, opponent)
        key = (own, opponent, order, carried, margin)
        cached = self._values.get(key)
        if cached is None:
            cached = self._values[key] = self._solve(own, opponent, order[1:], carried + order[0], margin)[0]
        return cached + offset

    def _check(self, own: int, opponent: int, order: tuple[int, ...]) -> None:
        if own == 0 or opponent == 0 or own.bit_count() != opponent.bit_count():
            raise ValueError("Both hands must hold the same, non-zero number of cards")
        if len(order) != own.bit_count() - 1:
            raise ValueError("There must be one face-down prize fewer than cards in hand")

    def strategy(self, own: int, opponent: int, order: tuple[int, ...], pot: int, margin: int) -> tuple[float, dict[int, float]]:
        """After a reveal: the equilibrium value and ``{card: probability}`` over ``own``'s cards.
        ``order`` are the face-down prizes in reveal order, ``pot`` the carried pot plus the revealed prize."""
        order = tuple(int(prize) for prize in order)
        self._check(own, opponent, order)
        offset = 0.0
        if self.reward == "margin":
            offset, margin = self.utility(margin), 0
        value, probabilities = self._solve(*self._base._relabel(own, opponent), order, pot, margin)
        return value + offset, dict(zip(self._base._cards[own], probabilities, strict=True))

    def payoff(self, own: int, opponent: int, order: tuple[int, ...], pot: int, margin: int) -> np.ndarray:
        """After a reveal: the exact value of every (own bid, opponent bid) pair, in ascending card order."""
        order = tuple(int(prize) for prize in order)
        self._check(own, opponent, order)
        offset = 0.0
        if self.reward == "margin":
            offset, margin = self.utility(margin), 0
        return np.asarray(self._payoff(*self._base._relabel(own, opponent), order, pot, margin)) + offset

    def _payoff(self, own: int, opponent: int, order: tuple[int, ...], pot: int, margin: int) -> list[list[float]]:
        value, cards = self.value, self._base._cards
        rows = []
        for bid in cards[own]:
            own_left = own & ~(1 << (bid - 1))
            row = []
            for rival_bid in cards[opponent]:
                opponent_left = opponent & ~(1 << (rival_bid - 1))
                if bid > rival_bid:
                    row.append(value(own_left, opponent_left, order, 0, margin + pot))
                elif bid < rival_bid:
                    row.append(value(own_left, opponent_left, order, 0, margin - pot))
                else:
                    row.append(value(own_left, opponent_left, order, pot if self._tie_carries else 0, margin))
            rows.append(row)
        return rows

    def _solve(self, own: int, opponent: int, order: tuple[int, ...], pot: int, margin: int) -> tuple[float, list[float]]:
        key = (own, opponent, order, pot, margin)
        cached = self._games.get(key)
        if cached is None:
            payoff = self._payoff(own, opponent, order, pot, margin)
            solution = solve_small_game(payoff) if len(payoff) <= SMALL_GAME else None
            if solution is None:
                value, row_strategy, _ = solve_matrix_game(np.asarray(payoff))
                solution = (value, row_strategy.tolist(), None)
            cached = self._games[key] = (solution[0], solution[1])
        return cached


# --------------------------------------------------------------------------- agents


def _decode(observations: np.ndarray, state: BatchState, players: np.ndarray) -> tuple[np.ndarray, ...]:
    """Per game: own hand, opponent hand and face-down prizes as bitmasks, then prize, carry and scores."""
    count = observations.shape[0]
    rows = np.arange(count)
    seats = np.broadcast_to(np.asarray(players, dtype=np.int64), (count,))
    own = (observations[:, 0:13] > 0).astype(np.int64) @ _BITS
    opponent = (observations[:, 13:26] > 0).astype(np.int64) @ _BITS
    prizes = (observations[:, 26:39] > 0).astype(np.int64) @ _BITS
    scores = np.asarray(state.scores)
    return own, opponent, prizes, np.asarray(state.current_prize), np.asarray(state.carried_pot), scores[rows, seats], scores[rows, 1 - seats]


class ExactSolverAgent:
    """Plays the exact equilibrium strategy of a small deck (reads v1 observations)."""

    observation_version = 1

    def __init__(self, solver: ExactSolver, seed: int = 0, name: str | None = None):
        self.solver = solver
        self.name = name or f"exact-{solver.reward}"
        self.random = np.random.default_rng(seed)

    def reseed(self, seed: int) -> None:
        self.random = np.random.default_rng(seed)

    def action_probabilities(self, observations, legal_masks, state, players) -> np.ndarray:
        if state.deck_size != self.solver.deck_size:
            raise ValueError(f"This solver is for {self.solver.deck_size} cards, not {state.deck_size}")
        own, opponent, prizes, prize, carried, own_score, rival_score = _decode(observations, state, players)
        result = np.zeros(legal_masks.shape, dtype=np.float64)
        for row in range(result.shape[0]):
            _, distribution = self.solver.strategy(
                int(own[row]), int(opponent[row]), int(prizes[row]), int(prize[row] + carried[row]), int(own_score[row] - rival_score[row])
            )
            for card, probability in distribution.items():
                result[row, card - 1] = probability
        return result

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        cumulative = np.cumsum(self.action_probabilities(observations, legal_masks, state, players), axis=1)
        draws = self.random.random(cumulative.shape[0]) * cumulative[:, -1]
        bids = (draws[:, None] < cumulative).argmax(axis=1) + 1
        return np.where(legal_masks[np.arange(bids.shape[0]), bids - 1] > 0, bids, (legal_masks > 0).argmax(axis=1) + 1)


def decode_order(observations: np.ndarray, deck_size: int, cards: int) -> np.ndarray:
    """The face-down prizes in reveal order (N, cards - 1), 1-based, from v3 observations (plan 6.7)."""
    if observations.shape[1] < 72:
        raise ValueError("Reading the prize order needs v3 observations")
    order = np.rint(observations[:, 60 : 60 + cards - 1].astype(np.float64) * deck_size).astype(np.int64)
    if np.any((order < 1) | (order > deck_size)):
        raise ValueError("The observation's prize order is incomplete")
    return order


class OrderedSolverAgent:
    """Plays the exact equilibrium of a small deck when the prize order is known (reads v3 observations)."""

    observation_version = 3

    def __init__(self, solver: OrderedSolver, seed: int = 0, name: str | None = None):
        self.solver = solver
        self.name = name or f"exact-open-{solver.reward}"
        self.random = np.random.default_rng(seed)

    def reseed(self, seed: int) -> None:
        self.random = np.random.default_rng(seed)

    def action_probabilities(self, observations, legal_masks, state, players) -> np.ndarray:
        if state.deck_size != self.solver.deck_size:
            raise ValueError(f"This solver is for {self.solver.deck_size} cards, not {state.deck_size}")
        own, opponent, _, prize, carried, own_score, rival_score = _decode(observations, state, players)
        order = decode_order(observations, state.deck_size, state.deck_size - state.round_number + 1)
        result = np.zeros(legal_masks.shape, dtype=np.float64)
        for row in range(result.shape[0]):
            _, distribution = self.solver.strategy(
                int(own[row]), int(opponent[row]), tuple(order[row].tolist()), int(prize[row] + carried[row]), int(own_score[row] - rival_score[row])
            )
            for card, probability in distribution.items():
                result[row, card - 1] = probability
        return result

    choose_batch = ExactSolverAgent.choose_batch


# --------------------------------------------------------------------------- best response

# A decision node, from the best responder's side: (own hand, opponent hand, face-down prizes,
# revealed prize, carried pot, own score, opponent score).
Node = tuple[int, int, int, int, int, int, int]


@dataclass(frozen=True)
class BestResponse:
    """The exact best response to one policy. ``value`` is its expected reward, i.e. the policy's exploitability."""

    agent: str
    deck_size: int
    reward: str
    value: float
    decision_nodes: int
    seconds: float
    bids: dict[Node, int] = field(repr=False, compare=False)

    @property
    def exploitability(self) -> float:
        return self.value

    @property
    def score_rate(self) -> float | None:
        """The best responder's win rate counting draws as half (``win_loss`` only)."""
        return (1.0 + self.value) / 2.0 if self.reward == "win_loss" else None


def order_code(order) -> int:
    """A prize order (1-based cards, next first) as an int: 4 bits per prize, the next one lowest."""
    code = 0
    for index, prize in enumerate(order):
        code |= int(prize) << (4 * index)
    return code


def order_of(code: int) -> tuple[int, ...]:
    """The prize order an ``order_code`` holds."""
    order = []
    while code:
        order.append(code & 15)
        code >>= 4
    return tuple(order)


def _query(agent: Agent, deck_size: int, round_number: int, nodes: list[Node], ties: str = "carry", open_order: bool = False) -> np.ndarray:
    """The agent's bid probabilities at each node, with the agent in seat 1 and the best responder in seat 0.

    With ``open_order`` a node's third entry is an ``order_code`` instead of a mask of face-down prizes."""
    array = np.asarray(nodes, dtype=np.int64)
    hands = np.stack([(array[:, 0:1] & _BITS) > 0, (array[:, 1:2] & _BITS) > 0], axis=1)
    order = None
    if open_order:
        order = np.asarray([order_of(int(node[2])) for node in nodes], dtype=np.int64).reshape(len(nodes), deck_size - round_number)
        prizes = np.zeros((len(nodes), MAX_RANK), dtype=bool)
        prizes[np.arange(len(nodes))[:, None], order - 1] = True
    else:
        prizes = (array[:, 2:3] & _BITS) > 0
    environment = VectorGOPSEnvironment.from_positions(
        deck_size, round_number, hands, prizes, array[:, 3], array[:, 4], array[:, 5:7], ties, order
    )
    players = np.ones(len(nodes), dtype=np.int64)
    probabilities = action_probabilities(
        agent, environment.observe(1, observation_version(agent)), environment.legal_mask(1), environment.view(), players
    )
    legal = environment.legal_mask(1) > 0
    if np.any(probabilities[~legal] > 1e-9) or not np.allclose(probabilities.sum(axis=1), 1.0, atol=1e-6):
        raise ValueError(f"Agent '{agent.name}' returned probabilities that are not a distribution over its legal bids")
    return probabilities


def best_response(
    agent: Agent, deck_size: int, reward: str = "win_loss", batch_size: int = 1 << 16, ties: str = "carry", order: str = "hidden"
) -> BestResponse:
    """Exactly solve for the best counter-strategy to ``agent`` and return its value.

    Every position reachable by any pair of bids is enumerated round by round, the agent is
    asked for its bid distribution at all of them in batches, and the best responder's values
    are backed up from the last round. Feasible up to about 6 cards (5 when ``order`` is "open":
    every prize order is a root, and the agent sees it, plan 6.7).
    """
    started = time.perf_counter()
    solver = ExactSolver(deck_size, reward, ties=ties)
    carries = ties == "carry"
    open_order = check_order(order) == "open"
    cards, sums, utility = solver._cards, solver._sums, solver.utility
    full = solver.full
    order_sums: dict[int, int] = {}

    def face_down_sum(code: int) -> int:
        if not open_order:
            return sums[code]
        total = order_sums.get(code)
        if total is None:
            total = order_sums[code] = sum(order_of(code))
        return total

    def decided(node: Node) -> bool:
        return reward == "win_loss" and abs(node[5] - node[6]) > face_down_sum(node[2]) + node[3] + node[4]

    def revealed_next(code: int) -> list[tuple[int, int]]:
        """(revealed prize, what stays face down) for every possible next reveal."""
        if open_order:
            return [(code & 15, code >> 4)]
        return [(revealed, _without(code, revealed)) for revealed in cards[code]]

    if open_order:
        roots = {(full, full, order_code(deal[1:]), deal[0], 0, 0, 0): 0 for deal in itertools.permutations(range(1, deck_size + 1))}
    else:
        roots = {(full, full, _without(full, prize), prize, 0, 0, 0): prize - 1 for prize in range(1, deck_size + 1)}
    levels: list[dict[Node, int]] = [roots]
    children: list[list[list[tuple]]] = []
    for _ in range(deck_size - 1):
        following: dict[Node, int] = {}
        level_children = []
        for node in levels[-1]:
            own, opponent, prizes, prize, carried, own_score, rival_score = node
            if decided(node):
                level_children.append([])
                continue
            pot = carried + prize
            node_children = []
            for bid in cards[own]:
                for rival_bid in cards[opponent]:
                    if bid > rival_bid:
                        after = (own_score + pot, rival_score, 0)
                    elif bid < rival_bid:
                        after = (own_score, rival_score + pot, 0)
                    else:
                        after = (own_score, rival_score, pot if carries else 0)
                    reveals = []
                    for revealed, face_down in revealed_next(prizes):
                        child = (_without(own, bid), _without(opponent, rival_bid), face_down, revealed, after[2], after[0], after[1])
                        index = following.get(child)
                        if index is None:
                            index = following[child] = len(following)
                        reveals.append(index)
                    node_children.append(reveals)
            level_children.append(node_children)
        levels.append(following)
        children.append(level_children)

    next_values: np.ndarray | None = None
    bids: dict[Node, int] = {}
    for depth in range(deck_size - 1, -1, -1):
        nodes = list(levels[depth])
        probabilities = np.concatenate(
            [_query(agent, deck_size, depth + 1, nodes[start : start + batch_size], ties, open_order) for start in range(0, len(nodes), batch_size)]
        )
        values = np.empty(len(nodes))
        for index, node in enumerate(nodes):
            own, opponent, prizes, prize, carried, own_score, rival_score = node
            own_cards, rival_cards = cards[own], cards[opponent]
            if decided(node):
                values[index] = utility(own_score - rival_score)
                bids[node] = own_cards[0]
                continue
            rival = probabilities[index, [card - 1 for card in rival_cards]]
            pot = carried + prize
            if depth == deck_size - 1:
                bid, rival_bid = own_cards[0], rival_cards[0]
                margin = own_score - rival_score + (pot if bid > rival_bid else -pot if bid < rival_bid else 0)
                values[index], bids[node] = utility(margin), bid
                continue
            outcomes = np.asarray([next_values[reveals].mean() for reveals in children[depth][index]]).reshape(len(own_cards), len(rival_cards))
            expected = outcomes @ rival
            best = int(expected.argmax())
            values[index], bids[node] = expected[best], own_cards[best]
        next_values = values
    assert next_values is not None
    return BestResponse(
        agent=agent.name,
        deck_size=deck_size,
        reward=reward,
        value=float(next_values.mean()),
        decision_nodes=sum(len(level) for level in levels),
        seconds=time.perf_counter() - started,
        bids=bids,
    )


class BestResponseAgent:
    """Plays a computed best response (deterministic). Falls back to the lowest card off the table."""

    observation_version = 1

    def __init__(self, response: BestResponse, name: str | None = None):
        self.response = response
        self.name = name or f"best-response-to-{response.agent}"

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        decoded = _decode(observations, state, players)
        fallback = (legal_masks > 0).argmax(axis=1) + 1
        return np.asarray(
            [self.response.bids.get(tuple(int(column[row]) for column in decoded), int(fallback[row])) for row in range(observations.shape[0])],
            dtype=np.int64,
        )


# --------------------------------------------------------------------------- reports


def score_against(agent: Agent, opponent: Agent, deck_size: int, games: int, seed: int = 0, ties: str = "carry") -> float:
    """``agent``'s score rate (draws count half) against ``opponent`` over ``games`` deals from each seat."""
    reseed(agent, seed)
    reseed(opponent, seed + 1)
    first = play_matchup(agent, opponent, games, seed, deck_size, ties)
    second = play_matchup(opponent, agent, games, seed, deck_size, ties)
    points = first.wins + second.losses + 0.5 * (first.draws + second.draws)
    return points / (2 * games)


def exploitability_report(
    agents: list[Agent], deck_size: int, reward: str = "win_loss", versus_games: int = 0, seed: int = 0, progress=None
) -> dict:
    """Exact best-response values for several agents.

    With ``versus_games`` > 0, each agent also plays the exact equilibrium agent (simulated,
    both seats) to show how much it gives up against optimal play, not just how exploitable it is.
    """
    equilibrium = ExactSolverAgent(ExactSolver(deck_size, reward), name="exact-solver")
    rows = []
    for agent in agents:
        response = best_response(agent, deck_size, reward)
        row = {
            "agent": response.agent,
            "exploitability": response.value,
            "bestResponseScoreRate": response.score_rate,
            "scoreVsExactSolver": score_against(agent, equilibrium, deck_size, versus_games, seed) if versus_games > 0 else None,
            "decisionNodes": response.decision_nodes,
            "seconds": round(response.seconds, 2),
        }
        rows.append(row)
        if progress:
            versus = "" if row["scoreVsExactSolver"] is None else f", {row['scoreVsExactSolver']:.3f} vs exact solver"
            progress(f"{response.agent}: exploitability {response.value:.4f}{versus} ({response.seconds:.1f}s)")
    return {"deckSize": deck_size, "reward": reward, "gameValue": 0.0, "versusGamesPerSeat": versus_games, "agents": rows}


def render_exploitability_markdown(report: dict) -> str:
    lines = [
        f"# Exact exploitability, {report['deckSize']}-card deck ({report['reward']} reward)",
        "",
        "Exploitability is the expected reward of the exact best response against each agent. "
        "A fresh game is worth 0, so 0 means unexploitable.",
        "",
        "| Agent | Exploitability | Best-response score rate | Score vs exact solver | Decision nodes | Seconds |",
        "|---|---:|---:|---:|---:|---:|",
    ]

    def number(value) -> str:
        return "n/a" if value is None else f"{value:.3f}"

    for row in report["agents"]:
        lines.append(
            f"| {row['agent']} | {row['exploitability']:.4f} | {number(row['bestResponseScoreRate'])} | "
            f"{number(row.get('scoreVsExactSolver'))} | {row['decisionNodes']:,} | {row['seconds']:.1f} |"
        )
    if report.get("versusGamesPerSeat"):
        lines += ["", f"Score vs exact solver: {report['versusGamesPerSeat']:,} simulated games per seat, draws count half."]
    return "\n".join(lines) + "\n"


def describe_solution(solver: ExactSolver, seconds: float) -> str:
    """A short text summary of a solve: value, size and the equilibrium opening."""
    lines = [
        f"{solver.deck_size}-card GOPS, {solver.reward} reward: game value {solver.game_value():+.6f} "
        f"({solver.positions:,} positions, {solver.matrix_games:,} matrix games, {seconds:.1f}s)",
        "Equilibrium first bid by first prize (probability of each card):",
    ]
    for prize, distribution in solver.opening().items():
        bids = ", ".join(f"{card}: {probability:.3f}" for card, probability in distribution.items() if probability > 5e-4)
        lines.append(f"  prize {prize:>2} -> {bids}")
    return "\n".join(lines)
