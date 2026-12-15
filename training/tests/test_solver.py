from pathlib import Path

import numpy as np
import pytest
import torch

from training.gops_rl.agents import (
    HEURISTICS,
    NoisyMatchAgent,
    PolicyAgent,
    RandomAgent,
    action_probabilities,
)
from training.gops_rl.arena import play_matchup
from training.gops_rl.model import ActorCritic
from training.gops_rl.ppo import PPOConfig, save_checkpoint
from training.gops_rl.solver import (
    BestResponseAgent,
    ExactSolver,
    ExactSolverAgent,
    best_response,
    solve_matrix_game,
)
from training.gops_rl.vector_env import REWARD_KINDS, BatchState, VectorGOPSEnvironment, deal_seeds, shape_reward


def _assert_equilibrium(payoff: np.ndarray, value: float, rows: np.ndarray, columns: np.ndarray) -> None:
    assert rows.min() >= 0 and columns.min() >= 0
    assert rows.sum() == pytest.approx(1.0) and columns.sum() == pytest.approx(1.0)
    # The certificate: neither player can do better than the value by deviating.
    assert (rows @ payoff).min() >= value - 1e-9
    assert (payoff @ columns).max() <= value + 1e-9


def test_matrix_games_known_solutions():
    rock_paper_scissors = np.array([[0, -1, 1], [1, 0, -1], [-1, 1, 0]], dtype=float)
    value, rows, columns = solve_matrix_game(rock_paper_scissors)
    assert value == pytest.approx(0.0, abs=1e-12)
    assert rows == pytest.approx(np.full(3, 1 / 3)) and columns == pytest.approx(np.full(3, 1 / 3))

    value, rows, columns = solve_matrix_game(np.array([[2.0, -1.0], [-1.0, 1.0]]))
    assert value == pytest.approx(0.2)
    assert rows == pytest.approx([0.4, 0.6]) and columns == pytest.approx([0.4, 0.6])

    saddle = np.array([[3.0, 1.0, 4.0], [2.0, 2.0, 5.0], [0.0, 1.0, 6.0]])
    value, rows, columns = solve_matrix_game(saddle)
    assert value == 2.0 and rows.tolist() == [0, 1, 0] and columns.tolist() == [0, 1, 0]


def test_matrix_games_random_certificates():
    random = np.random.default_rng(0)
    for _ in range(300):
        shape = tuple(random.integers(1, 8, size=2))
        payoff = random.choice([-1.0, -0.5, 0.0, 0.5, 1.0], size=shape) if random.random() < 0.5 else random.normal(size=shape)
        _assert_equilibrium(payoff, *solve_matrix_game(payoff))


def test_utilities_match_the_training_rewards():
    for kind in REWARD_KINDS:
        solver = ExactSolver(5, kind)
        margins = np.arange(-15, 16)
        assert [solver.utility(int(margin)) for margin in margins] == pytest.approx(shape_reward(margins, 15, kind).tolist())


@pytest.mark.parametrize("kind", REWARD_KINDS)
def test_fresh_games_are_worth_zero(kind: str):
    for deck_size in range(2, 6):
        assert ExactSolver(deck_size, kind).game_value() == pytest.approx(0.0, abs=1e-9)


def test_relabelling_hands_by_rank_does_not_change_values():
    canonical, plain = ExactSolver(4, "win_loss"), ExactSolver(4, "win_loss", canonical=False)
    assert canonical.positions == plain.positions == 0
    assert canonical.game_value() == pytest.approx(plain.game_value(), abs=1e-12)
    assert canonical.positions < plain.positions
    # Some lopsided mid-game positions: hands {1, 4} vs {2, 3}, prizes {1, 4} left, pot 2 carried.
    for margin in (-3, 0, 2):
        assert canonical.value(0b1001, 0b0110, 0b1001, 2, margin) == pytest.approx(plain.value(0b1001, 0b0110, 0b1001, 2, margin), abs=1e-12)
    assert canonical.opening() == plain.opening()


def test_equilibrium_values_shift_with_the_margin_under_the_margin_reward():
    solver = ExactSolver(4, "margin")
    # Under the margin reward the current margin just adds to the value.
    assert solver.value(0b0111, 0b1110, 0b0111, 0, 3) == pytest.approx(3 / 10 + solver.value(0b0111, 0b1110, 0b0111, 0, 0))
    # Holding the higher cards is worth something.
    assert solver.value(0b0111, 0b1110, 0b0111, 0, 0) < 0


@pytest.mark.parametrize("kind", REWARD_KINDS)
def test_the_equilibrium_strategy_cannot_be_exploited(kind: str):
    solver = ExactSolver(4, kind)
    response = best_response(ExactSolverAgent(solver), 4, kind)
    assert response.value == pytest.approx(0.0, abs=1e-9)


def test_deterministic_heuristics_are_fully_exploitable():
    for name in ("match-prize", "hoarder", "aggressor"):
        response = best_response(HEURISTICS[name](0), 4, "win_loss")
        assert response.value == pytest.approx(1.0)
        assert response.score_rate == pytest.approx(1.0)


@pytest.mark.parametrize("kind", ["win_loss", "margin"])
def test_best_response_value_matches_simulated_play(kind: str):
    response = best_response(RandomAgent(), 4, kind)
    assert 0.3 < response.value < 1.0
    games = 20000
    environment = VectorGOPSEnvironment(4)
    state = environment.reset(deal_seeds(np.random.default_rng(11), games))
    responder, opponent = BestResponseAgent(response), RandomAgent(seed=3)
    for _ in range(4):
        bids_zero = responder.choose_batch(environment.observe(0), environment.legal_mask(0), state, np.zeros(games, dtype=np.int64))
        bids_one = opponent.choose_batch(environment.observe(1), environment.legal_mask(1), state, np.ones(games, dtype=np.int64))
        state = environment.step(bids_zero, bids_one)
    rewards = environment.reward(0, kind)
    assert rewards.mean() == pytest.approx(response.value, abs=4 * rewards.std() / np.sqrt(games))


def test_exact_agent_plays_legal_bids_and_beats_random():
    result = play_matchup(ExactSolverAgent(ExactSolver(5, "win_loss"), seed=1), RandomAgent(2), 2000, seed=5, deck_size=5)
    assert result.wins > 3 * result.losses


def test_from_positions_matches_a_real_mid_game():
    environment = VectorGOPSEnvironment(13)
    environment.reset(np.array([42, 7, 99], dtype=np.uint64))
    random = np.random.default_rng(0)
    for _ in range(5):
        bids = [np.where(environment.legal_mask(seat) > 0, random.random((3, 13)), -1).argmax(axis=1) + 1 for seat in (0, 1)]
        environment.step(*bids)
    copy = VectorGOPSEnvironment.from_positions(
        13,
        environment.round_number,
        environment.hands,
        environment.unrevealed_prizes,
        environment.current_prize,
        environment.carried_pot,
        environment.scores,
    )
    for version in (1, 2):
        for seat in (0, 1):
            np.testing.assert_array_equal(copy.observe(seat, version), environment.observe(seat, version))
    np.testing.assert_array_equal(copy.legal_mask(1), environment.legal_mask(1))
    with pytest.raises(ValueError, match="Round 7 needs 7 cards"):
        VectorGOPSEnvironment.from_positions(13, 7, environment.hands, environment.unrevealed_prizes, environment.current_prize, environment.carried_pot, environment.scores)


def _batch_state(prizes, carried) -> BatchState:
    prizes = np.asarray(prizes)
    return BatchState(13, 1, prizes, np.asarray(carried), np.zeros((prizes.shape[0], 2), dtype=np.int64))


def test_noisy_match_probabilities_match_its_sampling():
    legal = np.zeros((2, 13), dtype=np.float32)
    legal[0, [0, 3, 4, 8, 12]] = 1
    legal[1, :] = 1
    state = _batch_state([5, 9], [3, 0])
    agent = NoisyMatchAgent(seed=4)
    exact = action_probabilities(agent, np.zeros((2, 56), dtype=np.float32), legal, state, np.zeros(2, dtype=np.int64))
    assert exact.sum(axis=1) == pytest.approx([1.0, 1.0])
    assert np.all(exact[legal == 0] == 0)
    samples = 40000
    repeated = BatchState(13, 1, np.repeat(state.current_prize, samples), np.repeat(state.carried_pot, samples), np.zeros((2 * samples, 2), dtype=np.int64))
    bids = agent.choose_batch(None, np.repeat(legal, samples, axis=0), repeated, None).reshape(2, samples)
    empirical = np.stack([np.bincount(row - 1, minlength=13) / samples for row in bids])
    assert empirical == pytest.approx(exact, abs=0.012)


def test_action_probabilities_for_random_deterministic_and_unsupported_agents():
    legal = np.zeros((1, 13), dtype=np.float32)
    legal[0, [1, 5, 9]] = 1
    state = _batch_state([6], [0])
    uniform = action_probabilities(RandomAgent(), np.zeros((1, 56)), legal, state, np.zeros(1, dtype=np.int64))
    assert uniform[0, [1, 5, 9]] == pytest.approx([1 / 3] * 3)
    one_hot = action_probabilities(HEURISTICS["match-prize"](0), np.zeros((1, 56)), legal, state, np.zeros(1, dtype=np.int64))
    assert one_hot[0].tolist() == [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]

    class Unsupported:
        name = "sampler"

        def reseed(self, seed: int) -> None: ...

        def choose_batch(self, observations, legal_masks, state, players):
            return np.full(legal_masks.shape[0], 2)

    with pytest.raises(ValueError, match="stochastic"):
        action_probabilities(Unsupported(), np.zeros((1, 56)), legal, state, np.zeros(1, dtype=np.int64))


def test_policy_probabilities_and_exploitability(tmp_path: Path):
    torch.manual_seed(0)
    path = tmp_path / "policy.pt"
    model = ActorCritic(16, observation_size=60)
    save_checkpoint(path, model, torch.optim.Adam(model.parameters()), 1, PPOConfig(hidden_size=16, deck_size=4), {})
    environment = VectorGOPSEnvironment(4)
    state = environment.reset(np.arange(5, dtype=np.uint64))
    observation, legal = environment.observe(1, 2), environment.legal_mask(1)
    players = np.ones(5, dtype=np.int64)
    sampled, greedy = PolicyAgent(path, torch.device("cpu")), PolicyAgent(path, torch.device("cpu"), temperature=0)
    probabilities = action_probabilities(sampled, observation, legal, state, players)
    assert probabilities.sum(axis=1) == pytest.approx(np.ones(5))
    assert np.all(probabilities[:, 4:] == 0)
    greedy_bids = greedy.choose_batch(observation, legal, state, players)
    assert (greedy_bids - 1).tolist() == probabilities.argmax(axis=1).tolist()
    # An untrained network is close to uniform, so it is about as exploitable as random play.
    random_value = best_response(RandomAgent(), 4, "win_loss").value
    assert best_response(sampled, 4, "win_loss").value == pytest.approx(random_value, abs=0.15)
    assert best_response(greedy, 4, "win_loss").value == pytest.approx(1.0)


def test_exploitability_report_and_markdown():
    from training.gops_rl.solver import exploitability_report, render_exploitability_markdown

    report = exploitability_report([RandomAgent(), HEURISTICS["match-prize"](0)], 3, "margin", versus_games=200, seed=1)
    assert [row["agent"] for row in report["agents"]] == ["random", "match-prize"]
    assert all(row["bestResponseScoreRate"] is None for row in report["agents"])  # only defined for win_loss
    assert all(0.0 <= row["scoreVsExactSolver"] <= 0.5 for row in report["agents"])  # both baselines lose to the equilibrium on these deals
    markdown = render_exploitability_markdown(report)
    assert "| random |" in markdown and "n/a" in markdown and "200 simulated games per seat" in markdown


# --------------------------------------------------------------------------- tie-break (plan 2.2)


def _mask(*cards: int) -> int:
    return sum(1 << (card - 1) for card in cards)


def test_tiebreak_keeps_winning_prizes_after_the_match_is_decided():
    # 40 points ahead with 15 left: every line wins, so plain win/loss dumps the lowest card.
    position = (_mask(2, 9, 13), _mask(3, 8, 12), _mask(1, 4), 10, 40)
    plain_value, plain = ExactSolver(13, "win_loss").strategy(*position)
    assert plain_value == 1.0 and plain[2] == 1.0
    value, strategy = ExactSolver(13, "win_loss", tiebreak=1e-3).strategy(*position)
    assert strategy[2] == 0.0 and 1.0 < value < 1.001


@pytest.mark.parametrize("kind", ["win_loss", "mixed"])
def test_tiebreak_costs_at_most_twice_its_weight(kind: str):
    tiebreak = 1e-3
    response = best_response(ExactSolverAgent(ExactSolver(4, kind, tiebreak=tiebreak)), 4, kind)
    assert -1e-9 <= response.value <= 2 * tiebreak


def test_tiebreak_zero_changes_nothing_and_bad_values_are_rejected():
    plain, explicit = ExactSolver(5, "win_loss"), ExactSolver(5, "win_loss", tiebreak=0.0)
    assert plain.opening() == explicit.opening()
    with pytest.raises(ValueError, match="tiebreak"):
        ExactSolver(5, "win_loss", tiebreak=1.0)
    plain.clear()
    assert plain.positions == plain.matrix_games == 0


# A 13-card endgame game (plan 2.2) whose last two rows are equal. The simplex used to pivot on a
# 3.6e-12 round-off entry here and returned NaN strategies.
DUPLICATE_ROWS = [
    [1.0000627736192953, -1.000175434511499, -1.0001672138237432, -1.0000374811692223],
    [1.0000617131739082, -1.000098903448362, -1.000175434511499, -1.0000515517016757],
    [0.33337687991191167, 1.000045064691406, 1.0000585368051838, -1.0000891410939534],
    [0.33337687991191167, 1.000045064691406, 1.0000585368051838, -1.0000891410939534],
]


def test_simplex_survives_equal_rows():
    payoff = np.asarray(DUPLICATE_ROWS)
    value, rows, columns = solve_matrix_game(payoff)
    _assert_equilibrium(payoff, value, rows, columns)


def test_regret_matching_fallback_is_close_to_an_equilibrium():
    from training.gops_rl.solver import regret_matching

    random = np.random.default_rng(4)
    for _ in range(20):
        payoff = random.uniform(-1, 1, size=(6, 6))
        value, rows, columns = regret_matching(payoff)
        exact, _, _ = solve_matrix_game(payoff)
        assert rows.sum() == pytest.approx(1.0) and columns.sum() == pytest.approx(1.0)
        # An approximate fallback: neither side can gain more than about 1e-2 by deviating.
        assert (rows @ payoff).min() >= exact - 2e-2 and (payoff @ columns).max() <= exact + 2e-2
        assert (payoff @ columns).max() - (rows @ payoff).min() < 2e-2


def _small_games(random: np.random.Generator, count: int) -> list[np.ndarray]:
    """Random games up to 7x7: Gaussian, small integers (many saddles and ties), duplicated rows and
    columns, and endgame-like entries a hair apart."""
    games = [np.asarray(DUPLICATE_ROWS)]
    for trial in range(count):
        rows, columns = (int(size) for size in random.integers(1, 8, size=2))
        kind = trial % 4
        if kind == 0:
            payoff = random.normal(size=(rows, columns))
        elif kind == 1:
            payoff = random.integers(-3, 4, size=(rows, columns)).astype(np.float64)
        elif kind == 2:
            payoff = random.normal(size=(rows, columns))
            payoff[random.integers(rows)] = payoff[0]
            payoff[:, random.integers(columns)] = payoff[:, 0]
        else:
            payoff = 1.0 + 1e-5 * random.integers(-5, 6, size=(rows, columns)) / 91
        games.append(payoff)
    return games


def test_small_games_are_solved_bit_for_bit_like_the_numpy_simplex():
    """Plan 2.7: the plain-Python solver for small games must not change a single result, because the
    TS port and the fixtures follow the NumPy simplex exactly."""
    from training.gops_rl.solver import SMALL_GAME, _solve_matrix_game_numpy, solve_small_game

    assert SMALL_GAME == 7
    mixed = 0
    for payoff in _small_games(np.random.default_rng(11), 4000):
        value, rows, columns = _solve_matrix_game_numpy(payoff)
        small = solve_small_game(payoff.tolist())
        assert small is not None
        assert small[0] == value
        np.testing.assert_array_equal(small[1], rows)
        np.testing.assert_array_equal(small[2], columns)
        through, through_rows, through_columns = solve_matrix_game(payoff)
        assert through == value and isinstance(through_rows, np.ndarray)
        np.testing.assert_array_equal(through_rows, rows)
        np.testing.assert_array_equal(through_columns, columns)
        mixed += rows.max() < 1
    assert mixed > 1000


def test_exact_solver_values_are_plain_left_to_right_sums():
    """The reveal average adds left to right, as the TS port does. (Python's sum() compensates
    plain floats, which would make the two drift apart by an ulp now and then.)"""
    solver = ExactSolver(5, "win_loss", tiebreak=1e-3)
    solver.game_value()
    for (own, opponent, prizes, carried, margin), value in list(solver._values.items())[::7]:
        total = 0.0
        reveals = solver._cards[prizes]
        for prize in reveals:
            total += solver._solve(own, opponent, prizes & ~(1 << (prize - 1)), carried + prize, margin)[0]
        assert type(value) is float and value == total / len(reveals)
