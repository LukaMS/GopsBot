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
        return None, torch.tensor(values)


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
