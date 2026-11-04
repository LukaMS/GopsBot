import json
from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest
import torch
import yaml

from training.gops_rl.model import ActorCritic
from training.gops_rl.ppo import PPOConfig, collect_rollout, generalized_advantages, linear_schedule, train


def test_linear_schedule():
    assert linear_schedule(0.02, 0.002, 1, 100) == pytest.approx(0.02)
    assert linear_schedule(0.02, 0.002, 51, 100) == pytest.approx(0.011)
    assert linear_schedule(3e-4, 0.0, 100, 100) == pytest.approx(3e-6)
    assert linear_schedule(1.0, 0.0, 500, 100) == 0.0  # clamped past the end


def test_gae_with_lambda_one_is_the_final_reward_advantage():
    values = torch.tensor([[0.1, -0.2], [0.3, 0.0], [0.5, -0.4]])
    rewards = torch.tensor([1.0, -1.0])
    advantages, returns = generalized_advantages(values, rewards, gamma=1.0, gae_lambda=1.0)
    assert torch.allclose(advantages, rewards - values)
    assert torch.allclose(returns, rewards.expand_as(values))


def test_gae_with_lambda_zero_is_one_step_td():
    values = torch.tensor([[0.1], [0.3], [0.5]])
    advantages, returns = generalized_advantages(values, torch.tensor([1.0]), gamma=1.0, gae_lambda=0.0)
    assert advantages.squeeze(1).tolist() == pytest.approx([0.3 - 0.1, 0.5 - 0.3, 1.0 - 0.5])
    assert returns.squeeze(1).tolist() == pytest.approx([0.3, 0.5, 1.0])


def test_gae_matches_the_explicit_lambda_sum():
    torch.manual_seed(0)
    values = torch.randn(13, 4)
    rewards = torch.randn(4)
    lam = 0.95
    advantages, _ = generalized_advantages(values, rewards, gamma=1.0, gae_lambda=lam)
    next_values = torch.cat([values[1:], rewards.unsqueeze(0)])
    deltas = next_values - values
    for step in range(13):
        expected = sum(lam**k * deltas[step + k] for k in range(13 - step))
        assert torch.allclose(advantages[step], expected, atol=1e-5)


def test_rollout_carries_gae_advantages():
    torch.manual_seed(1)
    config = replace(PPOConfig(), deck_size=5, episodes_per_update=32)
    rollout = collect_rollout(ActorCritic(16), ActorCritic(16), config, torch.device("cpu"), np.random.default_rng(0))
    assert rollout.advantages is not None
    assert torch.allclose(rollout.returns, rollout.advantages + rollout.old_values)


def test_training_logs_schedules_and_resume_continues_them(tmp_path: Path):
    config = yaml.safe_load((Path(__file__).parents[1] / "configs/smoke.yaml").read_text(encoding="utf-8"))
    config.update(updates=4, snapshot_interval=2, tier_updates=[4])
    config_path = tmp_path / "config.yaml"
    config_path.write_text(yaml.safe_dump(config), encoding="utf-8")
    first = train(config_path, tmp_path / "full", "cpu")
    full = [json.loads(line) for line in (first / "metrics.jsonl").read_text(encoding="utf-8").splitlines()]
    expected = PPOConfig.from_yaml(config_path)
    assert [entry["learningRate"] for entry in full] == pytest.approx(
        [linear_schedule(expected.learning_rate, expected.final_learning_rate, update, 4) for update in range(1, 5)]
    )
    assert full[0]["entropyCoefficient"] == pytest.approx(0.02) and full[-1]["entropyCoefficient"] < 0.01

    resumed_dir = train(config_path, tmp_path / "resumed", "cpu", resume=first / "checkpoints/checkpoint-0002.pt")
    resumed = [json.loads(line) for line in (resumed_dir / "metrics.jsonl").read_text(encoding="utf-8").splitlines()]
    assert [entry["update"] for entry in resumed] == [3, 4]
    assert [entry["learningRate"] for entry in resumed] == pytest.approx([entry["learningRate"] for entry in full[2:]])


def test_null_final_learning_rate_keeps_it_constant(tmp_path: Path):
    config = yaml.safe_load((Path(__file__).parents[1] / "configs/smoke.yaml").read_text(encoding="utf-8"))
    config.update(final_learning_rate=None, updates=2)
    config_path = tmp_path / "constant.yaml"
    config_path.write_text(yaml.safe_dump(config), encoding="utf-8")
    run_dir = train(config_path, tmp_path / "run", "cpu")
    rates = [json.loads(line)["learningRate"] for line in (run_dir / "metrics.jsonl").read_text(encoding="utf-8").splitlines()]
    assert rates == pytest.approx([config["learning_rate"]] * 2)
