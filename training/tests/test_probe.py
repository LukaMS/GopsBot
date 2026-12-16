import json

import numpy as np
import pytest
import torch

from training.gops_rl.agents import NearestPrizeAgent, RandomAgent
from training.gops_rl.arena import ArenaResult
from training.gops_rl.cli import build_parser, main
from training.gops_rl.model import ActorCritic
from training.gops_rl.probe import (
    HELD_OUT_OFFSET,
    GreedyPolicy,
    ProbeSettings,
    best_response_probe,
    probe_report,
    render_probe_markdown,
)
from training.gops_rl.solver import best_response

SMALL = ProbeSettings(deck_size=3, updates=30, games_per_update=64, hidden_size=32, checks=3, check_games=50, evaluation_games=200, seed=11)


def test_probe_beats_a_deterministic_agent_almost_always():
    # match-prize is exactly 1.0 exploitable, and the default net finds that in about 10k games.
    settings = ProbeSettings(deck_size=5, updates=40, games_per_update=256, checks=2, check_games=100, evaluation_games=200, seed=3)
    assert best_response_probe(NearestPrizeAgent(), settings)["scoreRate"] > 0.95


def test_probe_is_a_lower_bound_on_the_exact_exploitability():
    target = RandomAgent(1)
    exact = best_response(target, 3, "win_loss").value
    row = best_response_probe(target, SMALL)
    # 400 games give a standard error of about 0.02 on the score, or 0.05 on exploitability.
    assert 0.0 < row["exploitability"] <= exact + 0.1


def test_exploitability_is_on_the_exact_solver_scale_and_the_counts_add_up():
    row = best_response_probe(RandomAgent(1), SMALL)
    assert row["wins"] + row["losses"] + row["draws"] == 2 * SMALL.evaluation_games
    assert row["scoreRate"] == pytest.approx((row["wins"] + 0.5 * row["draws"]) / (2 * SMALL.evaluation_games), abs=1e-4)
    assert row["exploitability"] == pytest.approx(2 * row["scoreRate"] - 1, abs=2e-4)
    low, high = row["scoreRate95CI"]
    assert low <= row["scoreRate"] <= high


def test_same_seed_repeats_and_a_new_seed_differs():
    first = best_response_probe(RandomAgent(1), SMALL)
    second = best_response_probe(RandomAgent(1), SMALL)
    assert (first["wins"], first["losses"], first["curve"]) == (second["wins"], second["losses"], second["curve"])
    other = best_response_probe(RandomAgent(1), ProbeSettings(**{**SMALL.__dict__, "seed": 12}))
    assert other["curve"] != first["curve"]


def test_the_snapshot_is_picked_on_check_deals_and_the_score_comes_from_held_out_deals(monkeypatch):
    import training.gops_rl.probe as probe

    # The last check scores best, so the snapshot from that update has to be the one measured.
    monkeypatch.setattr(probe, "score_against", lambda learner, target, deck, games, seed: seed / 1e6)
    seeds = []
    states = []

    def fake_matchup(zero, one, games, seed, deck_size):
        seeds.append(seed)
        learner = zero if isinstance(zero, GreedyPolicy) else one
        states.append({key: value.clone() for key, value in learner.model.state_dict().items()})
        return ArenaResult(wins=1, losses=1, draws=0, mean_score_difference=0.0)

    monkeypatch.setattr(probe, "play_matchup", fake_matchup)
    row = best_response_probe(RandomAgent(1), SMALL)
    assert row["bestUpdate"] == SMALL.updates
    assert seeds == [SMALL.seed + HELD_OUT_OFFSET] * 2
    assert all(check["update"] + SMALL.seed < seeds[0] for check in row["curve"])


def test_an_earlier_better_snapshot_is_restored(monkeypatch):
    import training.gops_rl.probe as probe

    seen = []

    def score(learner, target, deck, games, seed):
        seen.append({key: value.clone() for key, value in learner.model.state_dict().items()})
        return 0.9 if len(seen) == 1 else 0.1

    measured = []

    def fake_matchup(zero, one, games, seed, deck_size):
        learner = zero if isinstance(zero, GreedyPolicy) else one
        measured.append({key: value.clone() for key, value in learner.model.state_dict().items()})
        return ArenaResult(wins=1, losses=1, draws=0, mean_score_difference=0.0)

    monkeypatch.setattr(probe, "score_against", score)
    monkeypatch.setattr(probe, "play_matchup", fake_matchup)
    row = best_response_probe(RandomAgent(1), SMALL)
    assert row["bestUpdate"] == SMALL.updates // SMALL.checks
    for key, value in measured[0].items():
        assert torch.equal(value, seen[0][key])
    assert any(not torch.equal(value, seen[-1][key]) for key, value in measured[0].items())


def test_greedy_policy_takes_the_most_likely_legal_bid():
    model = ActorCritic(8, 60)
    policy = GreedyPolicy(model, torch.device("cpu"))
    observations = np.random.default_rng(0).random((4, 60), dtype=np.float32)
    masks = np.zeros((4, 13), dtype=np.float32)
    masks[:, [2, 6]] = 1
    bids = policy.choose_batch(observations, masks, None, None)
    assert set(bids) <= {3, 7}
    with torch.no_grad():
        expected = model.distribution(torch.as_tensor(observations), torch.as_tensor(masks))[0].probs.argmax(dim=1).numpy() + 1
    assert np.array_equal(bids, expected)


@pytest.mark.parametrize("field", ["updates", "games_per_update", "checks", "check_games", "evaluation_games"])
def test_settings_reject_an_empty_budget(field):
    with pytest.raises(ValueError):
        ProbeSettings(**{field: 0})


def test_report_includes_the_exact_column_only_when_asked():
    plain = probe_report([RandomAgent(1)], SMALL)
    assert plain["agents"][0]["exactExploitability"] is None
    assert "Exact" not in render_probe_markdown(plain)
    exact = probe_report([RandomAgent(1)], SMALL, exact=True)
    assert exact["agents"][0]["exactExploitability"] == pytest.approx(best_response(RandomAgent(1), 3, "win_loss").value, abs=1e-4)
    assert "| Exact |" in render_probe_markdown(exact)


def test_cli_writes_the_report(tmp_path, monkeypatch, capsys):
    output = tmp_path / "report"
    arguments = "--deck-size 3 --updates 6 --games-per-update 16 --evaluation-games 10 --seed 5 --agent random --agent match-prize"
    monkeypatch.setattr("sys.argv", ["gops-rl", "probe", *arguments.split(), "--output", str(output)])
    main()
    report = json.loads((output / "probe.json").read_text(encoding="utf-8"))
    assert [row["agent"] for row in report["agents"]] == ["random", "match-prize"]
    assert report["settings"]["deck_size"] == 3
    assert "| random |" in (output / "probe.md").read_text(encoding="utf-8")
    assert str(output / "probe.md") in capsys.readouterr().out


def test_cli_needs_an_agent():
    arguments = build_parser().parse_args(["probe"])
    assert arguments.agents == []
    with pytest.raises(SystemExit):
        from training.gops_rl.cli import _run_probe_command

        _run_probe_command(arguments)


def test_evaluate_no_longer_calls_a_baseline_gap_an_exploitability_probe():
    from pathlib import Path

    source = (Path(__file__).parents[1] / "gops_rl" / "arena.py").read_text(encoding="utf-8")
    assert "exploitabilityProbe" not in source
    assert "worstBaselineShortfall" in source


def test_probe_saves_its_best_learner_as_a_greedy_checkpoint(tmp_path):
    from training.gops_rl.league_eval import parse_agent_spec
    from training.gops_rl.vector_env import VectorGOPSEnvironment

    report = probe_report([NearestPrizeAgent()], SMALL, save_dir=tmp_path)
    row = report["agents"][0]
    assert row["learner"] == "learner-1.pt"
    payload = torch.load(tmp_path / "learner-1.pt", weights_only=False)
    assert payload["update"] == row["bestUpdate"] and payload["probeTarget"] == row["agent"]
    saved = parse_agent_spec(f"ckpt:{tmp_path / 'learner-1.pt'}@0", torch.device("cpu"))[0]
    model = ActorCritic.from_config(payload["config"])
    model.load_state_dict(payload["model_state"])
    greedy = GreedyPolicy(model, torch.device("cpu"))
    environment = VectorGOPSEnvironment(3)
    state = environment.reset(np.arange(1, 40, dtype=np.uint64))
    observations, masks = environment.observe(0, saved.observation_version), environment.legal_mask(0)
    players = np.zeros(39, dtype=np.int64)
    np.testing.assert_array_equal(saved.choose_batch(observations, masks, state, players), greedy.choose_batch(observations, masks, state, players))
