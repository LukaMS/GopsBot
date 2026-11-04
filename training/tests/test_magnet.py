import json
from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest
import torch
import yaml

from training.gops_rl.model import ActorCritic
from training.gops_rl.ppo import PPOConfig, _magnet_log_probabilities, collect_rollout, ppo_update, train


def _rollout(config: PPOConfig, model: ActorCritic):
    return collect_rollout(model, model, config, torch.device("cpu"), np.random.default_rng(0))


def test_uniform_magnet_kl_is_log_legal_count_minus_entropy():
    torch.manual_seed(0)
    config = replace(PPOConfig(), deck_size=5, episodes_per_update=16, observation_version=1)
    model = ActorCritic(16)
    rollout = _rollout(config, model)
    magnet = _magnet_log_probabilities(None, rollout, torch.device("cpu"))
    legal = rollout.legal_masks > 0
    assert torch.allclose(magnet.exp().sum(dim=1), torch.ones(magnet.shape[0]))
    assert torch.allclose(magnet[legal].exp(), (1.0 / legal.sum(dim=1, keepdim=True).float()).expand_as(legal)[legal])
    with torch.no_grad():
        distribution, _ = model.distribution(rollout.observations, rollout.legal_masks)
        kl = (distribution.probs * (distribution.logits - magnet)).sum(dim=1)
    expected = torch.log(legal.sum(dim=1).float()) - distribution.entropy()
    assert torch.allclose(kl, expected, atol=1e-5)


def test_magnet_term_is_logged_and_zero_against_an_identical_magnet():
    torch.manual_seed(0)
    config = replace(PPOConfig(), deck_size=5, episodes_per_update=16, observation_version=1, magnet_coefficient=0.5, ppo_epochs=1, minibatch_size=4096)
    model = ActorCritic(16)
    rollout = _rollout(config, model)
    same = ActorCritic(16)
    same.load_state_dict(model.state_dict())
    optimizer = torch.optim.Adam(model.parameters(), lr=0.0)
    metrics = ppo_update(model, optimizer, rollout, config, torch.device("cpu"), magnet=same)
    assert metrics["magnetKL"] == pytest.approx(0.0, abs=1e-6)
    assert ppo_update(model, optimizer, rollout, config, torch.device("cpu"))["magnetKL"] > 0  # uniform magnet


def test_config_rejects_negative_magnet_settings():
    with pytest.raises(ValueError, match="magnet"):
        PPOConfig(magnet_coefficient=-0.1)


def test_training_with_a_moving_magnet_saves_it(tmp_path: Path):
    config = yaml.safe_load((Path(__file__).parents[1] / "configs/smoke.yaml").read_text(encoding="utf-8"))
    config.update(updates=3, snapshot_interval=3, tier_updates=[3], magnet_coefficient=0.2, magnet_interval=2)
    config_path = tmp_path / "magnet.yaml"
    config_path.write_text(yaml.safe_dump(config), encoding="utf-8")
    run_dir = train(config_path, tmp_path / "run", "cpu")
    metrics = [json.loads(line) for line in (run_dir / "metrics.jsonl").read_text(encoding="utf-8").splitlines()]
    assert all("magnetKL" in entry for entry in metrics)
    payload = torch.load(run_dir / "checkpoints/checkpoint-0003.pt", weights_only=False)
    # The magnet was replaced after update 2, so it is the update-2 policy, not the final one.
    assert "magnet_state" in payload
    assert any(not torch.equal(payload["magnet_state"][name], payload["model_state"][name]) for name in payload["model_state"])
