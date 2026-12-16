import json
from pathlib import Path

import numpy as np
import pytest
import torch
import yaml

from training.gops_rl.search import ValueSearchAgent, sample_bids
from training.gops_rl.solver import ExactSolver, best_response
from training.gops_rl.value_iteration import ValueIterationConfig, train_values

_BITS = 1 << np.arange(13)


class ExactValues(torch.nn.Module):
    """A stand-in value network that returns exact equilibrium values (v1 observations)."""

    observation_version = 1

    def __init__(self, solver: ExactSolver):
        super().__init__()
        self.solver = solver

    def forward(self, observation: torch.Tensor):
        o = observation.numpy()
        maximum = self.solver.maximum_score
        own, rival, face_down = ((o[:, start : start + 13] > 0) @ _BITS for start in (0, 13, 26))
        pot = o[:, 39:52].argmax(axis=1) + 1 + np.rint(o[:, 52] * maximum).astype(int)
        margin = np.rint((o[:, 53] - o[:, 54]) * maximum).astype(int)
        values = [self.solver.strategy(int(own[i]), int(rival[i]), int(face_down[i]), int(pot[i]), int(margin[i]))[0] for i in range(len(o))]
        return None, torch.tensor(values, dtype=torch.float64)


@pytest.mark.parametrize("reward", ["win_loss", "margin"])
def test_search_over_exact_values_is_unexploitable(reward: str):
    agent = ValueSearchAgent(ExactValues(ExactSolver(4, reward)), reward, torch.device("cpu"))
    assert best_response(agent, 4, reward).value == pytest.approx(0.0, abs=1e-9)


def test_sample_bids_respects_legality_and_exploration():
    legal = np.zeros((4000, 13), dtype=np.float32)
    legal[:, [2, 6, 9]] = 1
    probabilities = np.zeros((4000, 13))
    probabilities[:, 6] = 1.0
    random = np.random.default_rng(0)
    assert set(sample_bids(probabilities, legal, random).tolist()) == {7}
    explored = sample_bids(probabilities, legal, random, exploration=0.3)
    assert set(explored.tolist()) <= {3, 7, 10}
    assert np.mean(explored == 3) == pytest.approx(0.1, abs=0.02)


def test_value_iteration_smoke(tmp_path: Path):
    values = {**ValueIterationConfig().__dict__}
    values.update(deck_size=3, hidden_size=16, iterations=3, games_per_iteration=64, epochs=2, evaluation_interval=3)
    config = tmp_path / "value.yaml"
    config.write_text(yaml.safe_dump(values), encoding="utf-8")
    run_dir = train_values(config, tmp_path / "run", torch.device("cpu"), progress=lambda line: None)
    metrics = [json.loads(line) for line in (run_dir / "metrics.jsonl").read_text(encoding="utf-8").splitlines()]
    assert [entry["iteration"] for entry in metrics] == [1, 2, 3]
    assert metrics[0]["positions"] == 64 * 3 * 2
    assert 0.0 <= metrics[-1]["exploitability"] <= 1.0
    agent = ValueSearchAgent.from_checkpoint(run_dir / "checkpoints/checkpoint-0003.pt", torch.device("cpu"))
    assert agent.reward == "win_loss" and agent.observation_version == 2
    assert best_response(agent, 3, "win_loss").value == pytest.approx(metrics[-1]["exploitability"])


def test_search_agent_spec(tmp_path: Path):
    from training.gops_rl.league_eval import parse_agent_spec
    from training.gops_rl.model import ActorCritic

    path = tmp_path / "value.pt"
    config = {**ValueIterationConfig(deck_size=4, hidden_size=16).__dict__}
    torch.save({"model_state": ActorCritic(16, 60).state_dict(), "update": 1, "config": config, "metrics": {}}, path)
    [agent] = parse_agent_spec(f"bot=search:{path}", torch.device("cpu"))
    assert isinstance(agent, ValueSearchAgent) and agent.name == "bot" and agent.reward == "win_loss"


def _small_config(tmp_path: Path, **overrides) -> Path:
    values = {**ValueIterationConfig().__dict__}
    values.update(deck_size=3, hidden_size=16, iterations=4, games_per_iteration=32, epochs=1, evaluation_interval=1, evaluation_games=20)
    values.update(overrides)
    config = tmp_path / "value.yaml"
    config.write_text(yaml.safe_dump(values), encoding="utf-8")
    return config


def test_value_iteration_stops_when_targets_are_met(tmp_path: Path):
    config = _small_config(tmp_path, evaluation_opponents={"random": 0.01, "match-prize": 0.0})
    run_dir = train_values(config, tmp_path / "run", torch.device("cpu"), progress=lambda line: None)
    summary = json.loads((run_dir / "summary.json").read_text(encoding="utf-8"))
    assert summary == {**summary, "stopReason": "targets met", "iterations": 1}
    [metrics] = [json.loads(line) for line in (run_dir / "metrics.jsonl").read_text(encoding="utf-8").splitlines()]
    assert set(metrics["scores"]) == {"random", "match-prize"}
    assert metrics["targetMargin"] == pytest.approx(metrics["scores"]["random"] - 0.01)
    assert (run_dir / "best.pt").exists()


def test_value_iteration_time_limit_and_resume(tmp_path: Path):
    config = _small_config(tmp_path, evaluation_interval=0, max_hours=1e-9, evaluation_opponents={"random": 1.0})
    run_dir = train_values(config, tmp_path / "run", torch.device("cpu"), progress=lambda line: None)
    summary = json.loads((run_dir / "summary.json").read_text(encoding="utf-8"))
    assert summary["stopReason"].startswith("time limit") and summary["iterations"] == 1
    resumed = train_values(_small_config(tmp_path), tmp_path / "run", torch.device("cpu"), progress=lambda line: None, resume=run_dir / "checkpoints/checkpoint-0001.pt")
    iterations = [json.loads(line)["iteration"] for line in (resumed / "metrics.jsonl").read_text(encoding="utf-8").splitlines()]
    assert iterations == [1, 2, 3, 4]
    assert json.loads((resumed / "summary.json").read_text(encoding="utf-8"))["stopReason"] == "iteration limit"


def test_payoff_matrices_do_not_depend_on_chunking():
    from training.gops_rl.model import ActorCritic
    from training.gops_rl.vector_env import VectorGOPSEnvironment, deal_seeds

    torch.manual_seed(0)
    agent = ValueSearchAgent(ActorCritic(16, 60), "win_loss", torch.device("cpu"), observation_version=2)
    environment = VectorGOPSEnvironment(6)
    state = environment.reset(deal_seeds(np.random.default_rng(3), 40))
    state = environment.step(np.full(40, 2), np.full(40, 2))
    observation, players = environment.observe(1, 2), np.ones(40, dtype=np.int64)
    cards, whole = agent.payoff_matrices(observation, state, players)
    agent.children_per_chunk = 7
    same_cards, chunked = agent.payoff_matrices(observation, state, players)
    assert cards.shape == (40, 5) and whole.shape == (40, 5, 5)
    np.testing.assert_array_equal(cards, same_cards)
    np.testing.assert_array_equal(whole, chunked)


def _random_games(deck_size: int, games: int, rounds: int, seed: int = 3):
    from training.gops_rl.vector_env import VectorGOPSEnvironment, deal_seeds

    random = np.random.default_rng(seed)
    environment = VectorGOPSEnvironment(deck_size)
    state = environment.reset(deal_seeds(random, games))
    for _ in range(rounds):
        bids = [np.where(environment.legal_mask(seat) > 0, random.random((games, 13)), -1).argmax(axis=1) + 1 for seat in (0, 1)]
        state = environment.step(*bids)
    return environment, state


@pytest.mark.parametrize("threads", [1, 4])
def test_a_position_gets_the_same_values_however_the_batch_is_split(threads: int):
    """Plan 2.7: the values of a game don't depend on the rest of its batch (the network batch is
    padded to a multiple of 8 rows), so splitting games over processes changes no bid. In round 3
    (11 cards) a game has 1,210 children, so odd chunks give the row counts the padding exists for.
    On some CPUs (CI runners vary) float32 kernels still round differently by batch shape, by about
    1e-8, so the check allows float32 noise rather than demanding identical bits."""
    from training.gops_rl.contracts import SEARCH_CHECKPOINT
    from training.gops_rl.vector_env import BatchState

    # The shipped value net (256 x 3): small test nets don't reach the kernel that rounds differently.
    agent = ValueSearchAgent.from_checkpoint(SEARCH_CHECKPOINT, torch.device("cpu"))
    environment, state = _random_games(13, 21, 2)
    observation = environment.observe(0, 2)
    previous = torch.get_num_threads()
    try:
        torch.set_num_threads(4)
        cards, whole = agent.payoff_matrices(observation, state, 0)
        torch.set_num_threads(threads)
        parts = []
        for start, stop in [(0, 1), (1, 4), (4, 11), (11, 18), (18, 21)]:
            part = BatchState(13, state.round_number, state.current_prize[start:stop], state.carried_pot[start:stop], state.scores[start:stop])
            parts.append(agent.payoff_matrices(observation[start:stop], part, 0)[1])
    finally:
        torch.set_num_threads(previous)
    np.testing.assert_allclose(np.concatenate(parts), whole, rtol=0, atol=1e-6)


def test_round_one_is_searched_once_per_prize():
    from training.gops_rl.model import ActorCritic

    torch.manual_seed(2)
    agent = ValueSearchAgent(ActorCritic(32, 60), "win_loss", torch.device("cpu"), observation_version=2)
    environment, state = _random_games(6, 45, 0)
    calls = []
    search = agent._payoff_matrices
    agent._payoff_matrices = lambda *arguments: calls.append(arguments[0].shape[0]) or search(*arguments)
    for seat in (0, 1):
        observation = environment.observe(seat, 2)
        cards, cached = agent.payoff_matrices(observation, state, seat)
        direct_cards, direct = search(observation, state, seat)
        np.testing.assert_array_equal(cards, direct_cards)
        np.testing.assert_array_equal(cached, direct)
    assert calls == [6]  # the six openings, once


def test_exported_search_model_carries_the_openings(tmp_path: Path):
    from training.gops_rl.contracts import SEARCH_CHECKPOINT, SEARCH_MODEL
    from training.gops_rl.mlp_format import read_gmlp
    from training.gops_rl.search import export_search_model, opening_positions, opening_strategies

    output = tmp_path / "search.gmlp"
    summary = export_search_model(SEARCH_CHECKPOINT, output)
    assert summary["parityMaxDifference"] < 1e-5 and summary["observationVersion"] == 2
    exported, shipped = read_gmlp(output), read_gmlp(SEARCH_MODEL)
    search = exported.header["search"]
    assert search["reward"] == "win_loss" and search["deckSize"] == 13
    assert search["endgame"] == {"cards": 5, "tiebreak": 1e-3}
    export_search_model(SEARCH_CHECKPOINT, tmp_path / "plain.gmlp", 0)
    assert "endgame" not in read_gmlp(tmp_path / "plain.gmlp").header["search"]
    with pytest.raises(ValueError, match="at most 6"):
        export_search_model(SEARCH_CHECKPOINT, tmp_path / "big.gmlp", 7)
    openings = np.asarray(search["openings"])
    assert openings.shape == (13, 13)
    np.testing.assert_allclose(openings.sum(axis=1), 1.0, atol=1e-9)
    agent = ValueSearchAgent.from_checkpoint(SEARCH_CHECKPOINT, torch.device("cpu"))
    strategies, values = opening_strategies(agent)
    np.testing.assert_allclose(openings, strategies, atol=1e-12)
    np.testing.assert_allclose(search["openingValues"], values, atol=1e-12)
    # Each opening position has the prize face up, every other card face down and full hands.
    observations, masks, state = opening_positions()
    assert state.round_number == 1 and masks.sum() == 13 * 13
    np.testing.assert_array_equal(observations[:, 39:52], np.eye(13))
    # The committed release file holds the same weights and openings.
    for fresh, committed in zip(exported.layers, shipped.layers, strict=True):
        np.testing.assert_array_equal(fresh["weight"], committed["weight"])
    np.testing.assert_array_equal(exported.value[0], shipped.value[0])
    # Loose enough for float32 BLAS differences between machines (CI runs on Linux).
    np.testing.assert_allclose(np.asarray(shipped.header["search"]["openings"]), openings, atol=1e-4)


# --------------------------------------------------------------------------- exact endgame (plan 2.2)


def test_search_with_the_whole_game_as_endgame_is_the_exact_equilibrium():
    from training.gops_rl.model import ActorCritic

    agent = ValueSearchAgent(ActorCritic(16, 60), "win_loss", torch.device("cpu"), endgame_cards=4)
    agent.observation_version = 2
    assert best_response(agent, 4, "win_loss").value <= 2e-3


def test_search_endgame_switches_from_the_network_at_five_cards():
    from training.gops_rl.contracts import SEARCH_CHECKPOINT, search_positions
    from training.gops_rl.solver import ENDGAME_TIEBREAK

    plain = ValueSearchAgent.from_checkpoint(SEARCH_CHECKPOINT, torch.device("cpu"))
    endgame = ValueSearchAgent.from_checkpoint(SEARCH_CHECKPOINT, torch.device("cpu"), endgame_cards=5)
    assert endgame.name == "search-endgame:value-deck13-i120" and plain.endgame_cards == 0
    solver = ExactSolver(13, "win_loss", tiebreak=ENDGAME_TIEBREAK)
    for environment in search_positions(77, (8, 9, 11, 13)):
        observation, mask, state = environment.observe(0, 2), environment.legal_mask(0), environment.view()
        probabilities, values = endgame.solve(observation, mask, state, 0)
        if state.round_number == 8:
            network, network_values = plain.solve(observation, mask, state, 0)
            np.testing.assert_array_equal(probabilities, network)
            continue
        own, rival = (int(environment.hands[0, seat] @ _BITS) for seat in (0, 1))
        prizes = int(environment.unrevealed_prizes[0] @ _BITS)
        pot = int(state.current_prize[0] + state.carried_pot[0])
        value, strategy = solver.strategy(own, rival, prizes, pot, int(state.scores[0, 0] - state.scores[0, 1]))
        assert values[0] == pytest.approx(value, abs=1e-12)
        for card, probability in strategy.items():
            assert probabilities[0, card - 1] == pytest.approx(probability, abs=1e-12)
        assert probabilities[0].sum() == pytest.approx(1.0)


def test_search_endgame_agent_spec_and_memo_limit(tmp_path: Path):
    from training.gops_rl.league_eval import parse_agent_spec
    from training.gops_rl.model import ActorCritic

    path = tmp_path / "value.pt"
    config = {**ValueIterationConfig(deck_size=4, hidden_size=16).__dict__}
    torch.save({"model_state": ActorCritic(16, 60).state_dict(), "update": 1, "config": config, "metrics": {}}, path)
    [agent] = parse_agent_spec(f"search-endgame:{path}", torch.device("cpu"))
    assert agent.name == "search-endgame:value" and agent.endgame_cards == 5
    solver = agent.endgame_solver(4)
    solver.value(solver.full, solver.full, solver.full, 0, 0)
    agent.endgame_memo_limit = 1
    # A full memo survives the later endgame rounds and is emptied before the next fresh endgame.
    assert agent.endgame_solver(4, fresh=False) is solver and solver.matrix_games > 1
    assert agent.endgame_solver(4) is solver and solver.matrix_games == 0
    with pytest.raises(ValueError):
        ValueSearchAgent(ActorCritic(16, 60), "win_loss", torch.device("cpu"), endgame_cards=-1)
