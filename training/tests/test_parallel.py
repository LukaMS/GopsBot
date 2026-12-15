"""Plan 2.7: a search bot's games spread over worker processes play exactly as in one process."""

from pathlib import Path

import numpy as np
import pytest
import torch

from training.gops_rl.agents import RandomAgent
from training.gops_rl.arena import play_matchup
from training.gops_rl.league_eval import parse_agent_spec
from training.gops_rl.model import ActorCritic
from training.gops_rl.parallel import ParallelAgent, default_workers, parallel_if_worthwhile
from training.gops_rl.value_iteration import ValueIterationConfig


def _checkpoint(tmp_path: Path) -> Path:
    torch.manual_seed(5)
    path = tmp_path / "value.pt"
    config = {**ValueIterationConfig(deck_size=7, hidden_size=32).__dict__}
    torch.save({"model_state": ActorCritic(32, 60).state_dict(), "update": 1, "config": config, "metrics": {}}, path)
    return path


@pytest.mark.parametrize("kind", ["search-endgame", "exploit"])
def test_parallel_agent_plays_the_same_bids_as_the_serial_one(tmp_path: Path, kind: str):
    # 7 cards: round 1 from the cached openings, round 2 through the network, then the exact endgame.
    spec = f"{kind}:{_checkpoint(tmp_path)}"
    [serial] = parse_agent_spec(spec, torch.device("cpu"), 3)
    with ParallelAgent(spec, 2, seed=3) as parallel:
        assert parallel.name == serial.name and parallel.observation_version == serial.observation_version
        for seed in (11, 12):  # two matches in a row: the exploiting bot restarts its opponent model
            expected = play_matchup(serial, RandomAgent(seed), 37, seed, 7)
            got = play_matchup(parallel, RandomAgent(seed), 37, seed, 7)
            assert got == expected
        expected = play_matchup(RandomAgent(1), serial, 9, 5, 7)  # the other seat, fewer games than workers per chunk
        assert play_matchup(RandomAgent(1), parallel, 9, 5, 7) == expected


def test_a_worker_that_cannot_build_its_agent_is_reported(tmp_path: Path):
    with pytest.raises(RuntimeError, match="worker"):
        ParallelAgent(f"search:{tmp_path / 'missing.pt'}", 1)
    with pytest.raises(ValueError):
        ParallelAgent("random", 0)


def test_only_search_bots_are_worth_parallel_workers(tmp_path: Path):
    random = RandomAgent(0)
    assert parallel_if_worthwhile(random, "random", 4, 0) is random
    spec = f"search-endgame:{_checkpoint(tmp_path)}"
    [search] = parse_agent_spec(spec, torch.device("cpu"), 0)
    assert parallel_if_worthwhile(search, spec, 1, 0) is search
    wrapped = parallel_if_worthwhile(search, spec, 2, 0)
    try:
        assert isinstance(wrapped, ParallelAgent) and wrapped.workers == 2 and wrapped.name == search.name
    finally:
        wrapped.close()
    assert 1 <= default_workers() <= 8


def test_probe_cli_runs_a_search_target_on_workers(tmp_path: Path, monkeypatch):
    import json

    from training.gops_rl.cli import main

    output = tmp_path / "report"
    spec = f"search-endgame:{_checkpoint(tmp_path)}"
    arguments = ["--deck-size", "7", "--updates", "2", "--games-per-update", "16", "--evaluation-games", "8", "--workers", "2"]
    monkeypatch.setattr("sys.argv", ["gops-rl", "probe", *arguments, "--agent", spec, "--output", str(output)])
    main()
    report = json.loads((output / "probe.json").read_text(encoding="utf-8"))
    assert report["agents"][0]["agent"] == "search-endgame:value"
    assert np.isfinite(report["agents"][0]["scoreRate"])
