from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest
import torch

from training.gops_rl.model import ActorCritic
from training.gops_rl.opponents import OpponentPool, PFSPTracker, split_evenly
from training.gops_rl.ppo import PPOConfig, collect_rollout, save_checkpoint


def test_split_evenly():
    assert split_evenly(10, 3) == [4, 3, 3]
    assert split_evenly(2, 4) == [1, 1, 0, 0]
    assert split_evenly(5, 0) == []


def test_pfsp_prefers_snapshots_the_learner_struggles_against(tmp_path: Path):
    tracker = PFSPTracker(exponent=2.0, path=tmp_path / "pfsp.json")
    for _ in range(30):
        tracker.update("easy", 0.95)
        tracker.update("hard", 0.30)
    weights = tracker.weights(["easy", "hard", "new"])
    assert weights.sum() == pytest.approx(1.0)
    assert weights[1] > weights[2] > weights[0]  # hard > unseen (0.5) > easy
    assert weights[0] > 0  # the floor keeps beaten snapshots in rotation
    tracker.save()
    reloaded = PFSPTracker(path=tmp_path / "pfsp.json")
    assert reloaded.score_rates == pytest.approx(tracker.score_rates)


def _pool(tmp_path: Path, **overrides) -> OpponentPool:
    settings = dict(
        hidden_size=16,
        device=torch.device("cpu"),
        self_play_fraction=0.5,
        heuristic_fraction=0.175,
        heuristic_names=("match-prize", "noisy-match", "pot-aware"),
        snapshots_per_update=4,
        tracker=PFSPTracker(path=tmp_path / "pfsp.json"),
        seed=0,
    )
    settings.update(overrides)
    return OpponentPool(**settings)


def _snapshot(tmp_path: Path, name: str) -> Path:
    path = tmp_path / name
    model = ActorCritic(16)
    save_checkpoint(path, model, torch.optim.Adam(model.parameters()), 1, PPOConfig(hidden_size=16, observation_version=1), {})
    return path


def test_plan_without_snapshots_plays_the_snapshot_share_as_self_play(tmp_path: Path):
    groups = _pool(tmp_path).plan(ActorCritic(16), 1000, np.random.default_rng(0))
    counts = {group.name: group.games for group in groups}
    assert counts == {"self": 825, "heuristic:match-prize": 59, "heuristic:noisy-match": 58, "heuristic:pot-aware": 58}


def test_plan_mixes_self_heuristics_and_pfsp_snapshots(tmp_path: Path):
    pool = _pool(tmp_path)
    for index in range(3):
        pool.add_snapshot(_snapshot(tmp_path, f"checkpoint-{index:04d}.pt"))
    groups = pool.plan(ActorCritic(16), 1000, np.random.default_rng(1))
    counts = {group.name: group.games for group in groups}
    assert sum(counts.values()) == 1000
    assert counts["self"] == 500
    assert sum(count for name, count in counts.items() if name.startswith("heuristic:")) == 175
    assert sum(count for name, count in counts.items() if name.startswith("snapshot:")) == 325


def test_pfsp_sampling_follows_recorded_results(tmp_path: Path):
    pool = _pool(tmp_path, heuristic_names=(), self_play_fraction=0.0, heuristic_fraction=0.0, snapshots_per_update=1)
    easy, hard = _snapshot(tmp_path, "checkpoint-0001.pt"), _snapshot(tmp_path, "checkpoint-0002.pt")
    pool.add_snapshot(easy)
    pool.add_snapshot(hard)
    for _ in range(20):
        pool.record({"snapshot:checkpoint-0001.pt": (0.95, 100), "snapshot:checkpoint-0002.pt": (0.35, 100), "self": (0.5, 100)})
    random = np.random.default_rng(2)
    picks = [pool.plan(ActorCritic(16), 10, random)[0].name for _ in range(400)]
    assert picks.count("snapshot:checkpoint-0002.pt") > 0.9 * len(picks)
    assert (tmp_path / "pfsp.json").exists()


def test_rollout_reports_results_per_opponent(tmp_path: Path):
    torch.manual_seed(0)
    config = replace(PPOConfig(), deck_size=5, episodes_per_update=200)
    model = ActorCritic(16)
    pool = _pool(tmp_path)
    pool.add_snapshot(_snapshot(tmp_path, "checkpoint-0001.pt"))
    groups = pool.plan(model, config.episodes_per_update, np.random.default_rng(3))
    rollout = collect_rollout(model, groups, config, torch.device("cpu"), np.random.default_rng(4))
    assert rollout.actions.shape[0] == 200 * 5
    assert {name: games for name, (_, games) in rollout.opponent_results.items()} == {group.name: group.games for group in groups}
    # An untrained policy should lose most games to match-prize.
    assert rollout.opponent_results["heuristic:match-prize"][0] < 0.5
    weighted = sum(rate * games for rate, games in rollout.opponent_results.values()) / 200
    assert weighted == pytest.approx(rollout.score_rate)


def test_config_validation(tmp_path: Path):
    with pytest.raises(ValueError):
        PPOConfig(self_play_fraction=0.9, heuristic_fraction=0.2)
    with pytest.raises(ValueError):
        _pool(tmp_path, heuristic_names=("nobody",))
    legacy = tmp_path / "legacy.yaml"
    legacy.write_text("historical_opponent_probability: 0.2\n", encoding="utf-8")
    with pytest.raises(ValueError, match="opponent league"):
        PPOConfig.from_yaml(legacy)
