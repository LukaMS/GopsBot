"""The "ties discard" rule (plan 6.7): a tied prize is lost instead of carried to the next round."""

import json
from pathlib import Path

import numpy as np
import pytest
import torch

from training.gops_rl.agents import HEURISTICS
from training.gops_rl.environment import GOPSEnvironment
from training.gops_rl.league_eval import run_league
from training.gops_rl.search import ValueSearchAgent
from training.gops_rl.solver import ExactSolver, ExactSolverAgent, best_response, score_against
from training.gops_rl.value_iteration import ValueIterationConfig
from training.gops_rl.vector_env import VectorGOPSEnvironment

from test_search import ExactValues


def test_a_tie_loses_the_pot_under_discard():
    environment = GOPSEnvironment(5, ties="discard")
    state = environment.reset(42)
    first, second = state.current_prize, state.remaining_prizes[0]
    state = environment.step(3, 3)
    [tie] = state.history
    assert (tie.winner, tie.awarded, tie.carried_after) == (None, 0, 0)
    assert state.carried_pot == 0
    state = environment.step(5, 1)
    assert state.history[-1].pot_value == second and state.scores == (second, 0)
    # Points in play (v2 feature 57) count only what can still be won: the tied prize is gone.
    observation = environment.observe(0, 2)
    in_play = 15 - first - second
    assert observation[57] == pytest.approx(in_play / 15)
    assert observation[58] == pytest.approx(state.current_prize / in_play)
    # Every prize tied: nobody scores, and nothing is left over.
    environment.reset(7)
    for bid in range(1, 6):
        state = environment.step(bid, bid)
    assert state.scores == (0, 0) and state.carried_pot == 0 and environment.reward(0) == 0.0


def test_unknown_tie_rules_are_rejected():
    for build in (lambda: GOPSEnvironment(5, ties="split"), lambda: VectorGOPSEnvironment(5, "split"), lambda: ExactSolver(4, ties="split")):
        with pytest.raises(ValueError, match="tie rule"):
            build()
    with pytest.raises(ValueError, match="tie rule"):
        ValueIterationConfig(ties="split")


@pytest.mark.parametrize("deck_size", [5, 13])
def test_the_vector_environment_matches_the_reference_under_discard(deck_size):
    games = 48
    random = np.random.default_rng(deck_size + 100)
    seeds = random.integers(0, 2**32, size=games, dtype=np.uint64)
    references = [GOPSEnvironment(deck_size, ties="discard") for _ in range(games)]
    for reference, seed in zip(references, seeds, strict=True):
        reference.reset(int(seed))
    vector = VectorGOPSEnvironment(deck_size, "discard")
    state = vector.reset(seeds)
    assert state.ties == "discard"
    ties = 0
    for _ in range(deck_size):
        for player in (0, 1):
            for version in (1, 2):
                np.testing.assert_array_equal(vector.observe(player, version), np.stack([r.observe(player, version) for r in references]))
        masks = vector.legal_mask(0), vector.legal_mask(1)
        bids_zero = np.where(masks[0] > 0, random.random(masks[0].shape), -1).argmax(axis=1) + 1
        copy = (random.random(games) < 0.4) & (masks[1][np.arange(games), bids_zero - 1] > 0)
        bids_one = np.where(copy, bids_zero, np.where(masks[1] > 0, random.random(masks[1].shape), -1).argmax(axis=1) + 1)
        ties += int(np.sum(bids_zero == bids_one))
        vector.step(bids_zero, bids_one)
        for reference, bid_zero, bid_one in zip(references, bids_zero, bids_one, strict=True):
            reference.step(int(bid_zero), int(bid_one))
        assert vector.scores.tolist() == [list(reference.state.scores) for reference in references]
        assert not vector.carried_pot.any()
    assert ties > games
    assert np.all(vector.scores.sum(axis=1) <= deck_size * (deck_size + 1) // 2)


def test_points_in_play_is_unchanged_under_the_standard_rule():
    environment = GOPSEnvironment(13)
    environment.reset(42)
    for own, rival in ((5, 5), (6, 2), (13, 13), (1, 9)):
        environment.step(own, rival)
        observation = environment.observe(0, 2)
        scores = environment.state.scores
        assert observation[57] == np.float32((91 - scores[0] - scores[1]) / 91)


@pytest.mark.parametrize("kind", ["win_loss", "margin"])
def test_the_discard_equilibrium(kind: str):
    for deck_size in range(2, 6):
        assert ExactSolver(deck_size, kind, ties="discard").game_value() == pytest.approx(0.0, abs=1e-9)
    discard, carry = ExactSolver(4, kind, ties="discard"), ExactSolver(4, kind)
    assert best_response(ExactSolverAgent(discard), 4, kind, ties="discard").value == pytest.approx(0.0, abs=1e-9)
    # The rule changes the game: the standard equilibrium can be beaten under discard, and the reverse.
    assert best_response(ExactSolverAgent(carry), 4, kind, ties="discard").value > 1e-3
    assert best_response(ExactSolverAgent(discard), 4, kind).value > 1e-3
    # Hands {1, 3} and {1, 2}, prize 1 showing, prize 2 face down, two points behind: tie on the 1s and
    # the 3 takes 1 + 2 under carry (a win) but only 2 under discard (a draw).
    assert discard.payoff(0b101, 0b011, 0b10, 1, -2)[0][0] < carry.payoff(0b101, 0b011, 0b10, 1, -2)[0][0]


@pytest.mark.parametrize("reward", ["win_loss", "margin"])
def test_search_over_exact_discard_values_is_unexploitable_under_discard(reward: str):
    agent = ValueSearchAgent(ExactValues(ExactSolver(4, reward, ties="discard")), reward, torch.device("cpu"))
    assert best_response(agent, 4, reward, ties="discard").value == pytest.approx(0.0, abs=1e-9)


def test_the_search_endgame_follows_the_rule_of_the_game():
    from training.gops_rl.model import ActorCritic

    agent = ValueSearchAgent(ActorCritic(16, 60), "win_loss", torch.device("cpu"), endgame_cards=4)
    agent.observation_version = 2
    assert best_response(agent, 4, "win_loss", ties="discard").value <= 2e-3
    assert agent._endgame is not None and agent._endgame.ties == "discard"
    assert best_response(agent, 4, "win_loss").value <= 2e-3
    assert agent._endgame.ties == "carry"


def test_search_children_carry_no_pot_under_discard(monkeypatch):
    from training.gops_rl.model import ActorCritic

    agent = ValueSearchAgent(ActorCritic(16, 60), "win_loss", torch.device("cpu"))
    agent.observation_version = 2
    seen = {}
    original = agent._values

    def spy(deck_size, round_number, hands, unrevealed, prize, carried, scores, ties="carry", order=None):
        seen[ties] = np.asarray(carried)
        return original(deck_size, round_number, hands, unrevealed, prize, carried, scores, ties, order)

    monkeypatch.setattr(agent, "_values", spy)
    for ties in ("carry", "discard"):
        environment = VectorGOPSEnvironment(6, ties)
        state = environment.reset(np.asarray([3, 4], dtype=np.uint64))
        state = environment.step(np.asarray([2, 2]), np.asarray([1, 1]))
        agent.solve(environment.observe(0, 2), environment.legal_mask(0), state, 0)
    assert seen["carry"].any() and not seen["discard"].any()


def test_a_league_under_discard(tmp_path: Path):
    agents = [HEURISTICS[name](0) for name in ("random", "match-prize")]
    run_league(agents, 50, 3, tmp_path, deck_size=5, bootstrap_samples=0, progress=None, ties="discard")
    report = json.loads((tmp_path / "league.json").read_text(encoding="utf-8"))
    assert report["ties"] == "discard" and report["deckSize"] == 5
    assert "ties: discard" in (tmp_path / "league.md").read_text(encoding="utf-8")
    assert score_against(agents[1], agents[0], 5, 50, 3, "discard") > 0.5


# --------------------------------------------------------------------------- fixture and shipped tiers

from training.gops_rl.contracts import TIER_MODELS, TIES_FIXTURE, TIES_FOLDERS, ties_fixture  # noqa: E402
from training.gops_rl.export import _sha256  # noqa: E402
from training.gops_rl.search import checkpoint_ties  # noqa: E402
from training.gops_rl.tiers import export_tiers, load_tier  # noqa: E402

ROOT = Path(__file__).parents[2]


def test_ties_fixture_is_up_to_date():
    # Regenerate with `python -m training.gops_rl write-fixtures` after re-exporting the discard tiers.
    expected = json.loads(TIES_FIXTURE.read_text(encoding="utf-8"))
    fresh = json.loads(json.dumps(ties_fixture()))
    assert expected["matches"] == fresh["matches"]
    assert expected["endgames"] == fresh["endgames"]
    assert [(e["deckSize"], e["file"], e["sha256"]) for e in expected["experts"]] == [(e["deckSize"], e["file"], e["sha256"]) for e in fresh["experts"]]
    for old_expert, new_expert in zip(expected["experts"], fresh["experts"], strict=True):
        for old_game, new_game in zip(old_expert["games"], new_expert["games"], strict=True):
            for old, new in zip(old_game["rounds"], new_game["rounds"], strict=True):
                assert (old["bid"], old["rivalBid"]) == (new["bid"], new["rivalBid"])
                np.testing.assert_allclose(old["strategy"], new["strategy"], atol=1e-6)
                assert abs(old["budget"] - new["budget"]) < 1e-6
    assert [(t["deckSize"], t["files"]) for t in expected["tiers"]] == [(t["deckSize"], t["files"]) for t in fresh["tiers"]]
    for old_tiers, new_tiers in zip(expected["tiers"], fresh["tiers"], strict=True):
        for old, new in zip(old_tiers["positions"], new_tiers["positions"], strict=True):
            assert (old["prize"], old["cards"]) == (new["prize"], new["cards"])
            for tier in ("beginner", "casual", "skilled"):
                np.testing.assert_allclose(old[tier], new[tier], atol=1e-12)


@pytest.mark.parametrize("deck_size", sorted(TIES_FOLDERS))
def test_shipped_discard_tiers_match_their_manifest_and_rule(deck_size):
    folder = TIER_MODELS / TIES_FOLDERS[deck_size]
    if not (folder / "manifest.json").exists():
        pytest.skip(f"{folder.name} not exported")
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["ties"] == "discard" and manifest.get("deckSize", 13) == deck_size
    assert [entry["difficulty"] for entry in manifest["models"]] == ["beginner", "casual", "skilled", "expert"]
    for entry in manifest["models"]:
        path = folder / entry["file"]
        assert _sha256(path) == entry["sha256"]
        assert entry["modelVersion"].endswith("-discard")
        if path.suffix == ".json":
            assert b"\r" not in path.read_bytes()
    expert = next(entry for entry in manifest["models"] if entry["difficulty"] == "expert")
    from training.gops_rl.mlp_format import read_gmlp

    search = read_gmlp(folder / expert["file"]).header["search"]
    assert search["ties"] == "discard" and search["deckSize"] == deck_size
    # The shipped round-1 matrices are the discard search's, not the standard one's.
    agent = load_tier(folder / expert["file"])
    from training.gops_rl.search import opening_positions

    shipped = np.asarray(search["openingMatrices"])
    matrices = {}
    for ties in ("discard", "carry"):
        observations, _, state = opening_positions(deck_size, agent.observation_version, ties)
        matrices[ties] = agent._payoff_matrices(observations, state, 0)[1]
    np.testing.assert_allclose(shipped, matrices["discard"], atol=1e-6)
    assert np.abs(shipped - matrices["carry"]).max() > 1e-3


@pytest.mark.parametrize("deck_size", sorted(TIES_FOLDERS))
def test_discard_ladders_bid_over_the_prize_and_the_open_ones_share_them(deck_size):
    # Plan 6.12: Skilled under discard bids a little over the prize (a persona offset), and so does
    # Casual on the quick lengths (the 13-card Casual only wastes less). The open-hand discard ladder
    # reuses the same lower tiers.
    folder = TIER_MODELS / TIES_FOLDERS[deck_size]
    if not (folder / "manifest.json").exists():
        pytest.skip(f"{folder.name} not exported")
    models = {entry["difficulty"]: entry for entry in json.loads((folder / "manifest.json").read_text(encoding="utf-8"))["models"]}
    for tier in ("casual", "skilled"):
        settings = models[tier]["settings"]
        persona = settings.get("persona", settings)
        assert persona.get("offset", 0) > 0 or (tier, deck_size) == ("casual", 13)
    assert "offset" not in models["beginner"]["settings"]
    open_folder = TIER_MODELS / f"{TIES_FOLDERS[deck_size]}-open"
    if (open_folder / "manifest.json").exists():
        opened = {entry["difficulty"]: entry for entry in json.loads((open_folder / "manifest.json").read_text(encoding="utf-8"))["models"]}
        for tier in ("beginner", "casual", "skilled"):
            assert opened[tier]["settings"] == models[tier]["settings"]
            assert opened[tier]["trainingRun"] == models[tier]["trainingRun"]


def test_export_refuses_a_checkpoint_trained_under_the_other_rule(tmp_path):
    config = json.loads((ROOT / "training/configs/tiers-quick7-discard.json").read_text(encoding="utf-8"))
    config["tiers"]["expert"]["checkpoint"] = str(ROOT / "training/releases/value-deck7-i60.pt")
    path = tmp_path / "config.json"
    path.write_text(json.dumps(config), encoding="utf-8")
    with pytest.raises(ValueError, match="trained with ties carry, not discard"):
        export_tiers(path, tmp_path / "out")
    assert checkpoint_ties(ROOT / "training/releases/value-deck7-i60.pt") == "carry"
    path.write_text(json.dumps({**config, "ties": "split"}), encoding="utf-8")
    with pytest.raises(ValueError, match="tie rule"):
        export_tiers(path, tmp_path / "out")
