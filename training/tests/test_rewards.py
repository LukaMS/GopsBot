from dataclasses import replace

import numpy as np
import pytest
import torch

from training.gops_rl.model import ActorCritic
from training.gops_rl.ppo import PPOConfig, collect_rollout
from training.gops_rl.vector_env import VectorGOPSEnvironment, shape_reward


def test_reward_kinds():
    margins = np.asarray([3, 0, -91, 91])
    assert shape_reward(margins, 91, "margin").tolist() == pytest.approx([3 / 91, 0, -1, 1])
    assert shape_reward(margins, 91, "win_loss").tolist() == [1, 0, -1, 1]
    assert shape_reward(margins, 91, "mixed").tolist() == pytest.approx([1 + 0.3 / 91, 0, -1.1, 1.1])
    with pytest.raises(ValueError):
        shape_reward(margins, 91, "score")


def test_environment_rewards_by_kind_and_seat():
    environment = VectorGOPSEnvironment()
    environment.reset(np.asarray([42]))
    for bid_zero, bid_one in zip(range(1, 14), range(13, 0, -1), strict=True):  # the seed-42 fixture: 47-44
        environment.step(bid_zero, bid_one)
    assert environment.reward(0, "win_loss").tolist() == [1.0]
    assert environment.reward(1, "win_loss").tolist() == [-1.0]
    assert environment.reward(0, "mixed")[0] == pytest.approx(1 + 0.1 * 3 / 91)
    assert environment.reward(1)[0] == pytest.approx(-3 / 91)  # margin stays the default


def test_config_defaults_to_mixed_and_rejects_unknown_rewards():
    assert PPOConfig().reward == "mixed"
    with pytest.raises(ValueError):
        PPOConfig(reward="points")


@pytest.mark.parametrize("kind", ["win_loss", "margin", "mixed"])
def test_rollout_returns_use_the_configured_reward(kind):
    torch.manual_seed(0)
    config = replace(PPOConfig(), deck_size=5, episodes_per_update=64, reward=kind, gae_lambda=1.0)  # Monte-Carlo returns
    model = ActorCritic(16)
    rollout = collect_rollout(model, model, config, torch.device("cpu"), np.random.default_rng(3))
    final = rollout.returns.reshape(config.deck_size, -1).double().round(decimals=6)
    assert torch.equal(final[0], final[-1])  # one final reward per game at every step (up to float rounding)
    expected_outcomes = np.sign(final[0].numpy())
    if kind == "win_loss":
        assert set(final[0].tolist()) <= {-1.0, 0.0, 1.0}
    elif kind == "margin":
        assert final[0].abs().max() <= 1.0
    else:
        assert np.all(np.abs(final[0].numpy() - expected_outcomes) <= 0.1 + 1e-6)
    assert rollout.score_rate == pytest.approx(float(np.mean((expected_outcomes + 1) / 2)))
