import json
from pathlib import Path

import numpy as np
import pytest
import torch

from training.gops_rl.agents import HEURISTICS, MlpFilePolicyAgent, reseed
from training.gops_rl.arena import play_matchup
from training.gops_rl.vector_env import VectorGOPSEnvironment
from training.gops_rl.league_eval import (
    PairRecord,
    _pair_matrices,
    build_report,
    elo_from_log_strengths,
    fit_bradley_terry,
    parse_agent_spec,
    render_markdown,
    run_league,
)

MODELS = Path(__file__).parents[2] / "web/public/models"
V1_MODELS = Path(__file__).parents[2] / "training/releases/v1-gmlp"


def test_bradley_terry_recovers_known_ratings():
    true_elo = np.asarray([0.0, 150.0, 400.0])
    random = np.random.default_rng(1)
    records = []
    for row in range(3):
        for column in range(row + 1, 3):
            expected = 1.0 / (1.0 + 10 ** ((true_elo[column] - true_elo[row]) / 400.0))
            wins = int(random.binomial(200000, expected))
            records.append(PairRecord(row, column, wins, 200000 - wins, 0, 0.0))
    points, games = _pair_matrices(3, records)
    elo = elo_from_log_strengths(fit_bradley_terry(points, games), anchor=0)
    assert elo == pytest.approx(true_elo, abs=5.0)


def test_bradley_terry_stays_finite_for_a_clean_sweep():
    records = [PairRecord(0, 1, 100, 0, 0, 10.0)]
    points, games = _pair_matrices(2, records)
    elo = elo_from_log_strengths(fit_bradley_terry(points, games), anchor=1)
    assert np.all(np.isfinite(elo)) and elo[0] > 600


@pytest.mark.parametrize("name", sorted(HEURISTICS))
def test_heuristics_always_bid_legal_cards(name):
    agent = HEURISTICS[name](3)
    opponent = HEURISTICS["random"](4)
    for deck_size in (5, 13):
        result = play_matchup(agent, opponent, 40, seed=11, deck_size=deck_size)
        assert result.wins + result.losses + result.draws == 40


def test_reseeding_makes_stochastic_agents_reproducible():
    agent = HEURISTICS["noisy-match"](0)
    opponent = HEURISTICS["random"](0)
    outcomes = []
    for _ in range(2):
        reseed(agent, 5)
        reseed(opponent, 6)
        outcomes.append(play_matchup(agent, opponent, 50, seed=7))
    assert outcomes[0] == outcomes[1]


def test_agent_spec_parsing():
    device = torch.device("cpu")
    (renamed,) = parse_agent_spec("mirror=match-prize", device)
    assert renamed.name == "mirror"
    with pytest.raises(ValueError):
        parse_agent_spec("not-a-bot", device)
    with pytest.raises(ValueError):
        parse_agent_spec("ckpt", device)


@pytest.mark.skipif(not (V1_MODELS / "manifest.json").exists(), reason="v1 release models not present")
def test_release_spec_loads_every_v1_tier_and_plays_legally():
    agents = parse_agent_spec("release:" + str(V1_MODELS) + "@0.5", torch.device("cpu"))
    assert [agent.name for agent in agents] == ["beginner@0.5", "casual@0.5", "skilled@0.5", "expert@0.5"]
    assert all(isinstance(agent, MlpFilePolicyAgent) for agent in agents)
    greedy = MlpFilePolicyAgent(V1_MODELS / "expert-v1.gmlp", temperature=0)
    environment = VectorGOPSEnvironment()
    state = environment.reset(np.asarray([42]))
    observation = environment.observe(0)
    mask = environment.legal_mask(0)
    assert 1 <= int(greedy.choose_batch(observation, mask, state, np.zeros(1))[0]) <= 13
    result = play_matchup(agents[0], agents[3], 30, seed=2)
    assert result.wins + result.losses + result.draws == 30


@pytest.mark.skipif(not (MODELS / "manifest.json").exists(), reason="release models not present")
def test_release_spec_builds_the_engine_tiers():
    from training.gops_rl.exploit import ExploitingSearchAgent
    from training.gops_rl.tiers import PersonaAgent, TierPolicyAgent

    agents = parse_agent_spec("release:" + str(MODELS), torch.device("cpu"))
    assert [agent.name for agent in agents] == ["beginner", "casual", "skilled", "expert"]
    assert [type(agent) for agent in agents] == [PersonaAgent, TierPolicyAgent, TierPolicyAgent, ExploitingSearchAgent]
    with pytest.raises(ValueError):
        parse_agent_spec("release:" + str(MODELS) + "@0.5", torch.device("cpu"))
    result = play_matchup(agents[0], agents[2], 30, seed=2)
    assert result.wins + result.losses + result.draws == 30


def test_small_league_writes_consistent_reports(tmp_path):
    device = torch.device("cpu")
    agents = [agent for name in ("random", "match-prize", "hoarder") for agent in parse_agent_spec(name, device, 1)]
    markdown = run_league(agents, games_per_seat=60, seed=3, output_dir=tmp_path, deck_size=6, bootstrap_samples=20, progress=None)
    report = json.loads((tmp_path / "league.json").read_text(encoding="utf-8"))
    ratings = {entry["name"]: entry for entry in report["ratings"]}
    assert ratings["random"]["elo"] == 0.0
    for entry in report["ratings"]:
        low, high = entry["elo95CI"]
        assert low <= entry["elo"] + 1e-6 and entry["elo"] <= high + 1e-6
    forward = report["matrix"]["match-prize"]["random"]["scoreRate"]
    backward = report["matrix"]["random"]["match-prize"]["scoreRate"]
    assert forward + backward == pytest.approx(1.0, abs=1e-3)
    assert "| **match-prize** |" in markdown.read_text(encoding="utf-8")


def test_report_rendering_without_random_anchor():
    class Fixed:
        def __init__(self, name):
            self.name = name

    records = [PairRecord(0, 1, 30, 10, 0, 4.0)]
    report = build_report([Fixed("a"), Fixed("b")], records, 20, 0, 13, bootstrap_samples=0)
    assert report["anchor"] == "mean"
    assert report["ratings"][0]["name"] == "a"
    assert "| 1 | a |" in render_markdown(report)


def test_vectorized_nearest_breaks_ties_like_the_original_rule():
    from training.gops_rl.agents import _highest, _lowest, _nearest

    masks = np.zeros((3, 13), dtype=np.float32)
    masks[0, [3, 5]] = 1  # cards 4 and 6, target 5: tie
    masks[1, [3, 5]] = 1
    masks[2, [0, 12]] = 1  # cards 1 and 13
    targets = np.asarray([5.0, 5.0, 12.4])
    assert _nearest(masks, targets).tolist() == [4, 4, 13]
    assert _nearest(masks, targets, prefer_higher=True).tolist() == [6, 6, 13]
    assert _lowest(masks).tolist() == [4, 4, 1]
    assert _highest(masks).tolist() == [6, 6, 13]


def test_parallel_round_robin_matches_serial():
    from training.gops_rl.league_eval import round_robin

    device = torch.device("cpu")
    agents = [agent for name in ("random", "noisy-match", "match-prize", "hoarder") for agent in parse_agent_spec(name, device, 4)]
    serial = round_robin(agents, 40, seed=11, deck_size=7, progress=None)
    parallel = round_robin(agents, 40, seed=11, deck_size=7, progress=None, workers=2)
    assert serial == parallel
