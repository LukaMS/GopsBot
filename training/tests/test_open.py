"""Open hand (plan 6.7): the prize order dealt face up, observation v3, and the known-order solver and search."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest
import torch

from training.gops_rl.agents import HEURISTICS
from training.gops_rl.environment import ORDER_SLOTS, GOPSEnvironment, check_order, order_version, shuffled_prizes
from training.gops_rl.league_eval import run_league
from training.gops_rl.search import ValueSearchAgent
from training.gops_rl.solver import (
    _BITS,
    ExactSolver,
    ExactSolverAgent,
    OrderedSolver,
    OrderedSolverAgent,
    best_response,
    decode_order,
    order_code,
    order_of,
    score_against,
)
from training.gops_rl.value_iteration import ValueIterationConfig
from training.gops_rl.vector_env import VectorGOPSEnvironment

ROOT = Path(__file__).parents[2]


def test_v3_lists_the_face_down_prizes_in_order():
    environment = GOPSEnvironment(9)
    state = environment.reset(42)
    observation = environment.observe(0, 3)
    assert observation.shape == (72,)
    np.testing.assert_array_equal(observation[:60], environment.observe(0, 2))
    order = shuffled_prizes(42, 9)
    np.testing.assert_allclose(observation[60:68], np.asarray(order[1:], dtype=np.float32) / 9)
    assert not observation[68:].any() and ORDER_SLOTS == 12
    environment.step(1, 2)
    np.testing.assert_allclose(environment.observe(1, 3)[60:67], np.asarray(state.remaining_prizes[1:], dtype=np.float32) / 9)


@pytest.mark.parametrize("deck_size", [13, 7])
def test_vector_and_reference_agree_on_v3(deck_size: int):
    random = np.random.default_rng(deck_size)
    seeds = random.integers(0, 2**32, size=6, dtype=np.uint64)
    vector = VectorGOPSEnvironment(deck_size)
    vector.reset(seeds)
    references = [GOPSEnvironment(deck_size) for _ in seeds]
    for reference, seed in zip(references, seeds, strict=True):
        reference.reset(int(seed))
    for _ in range(deck_size):
        for seat in (0, 1):
            np.testing.assert_array_equal(vector.observe(seat, 3), np.stack([r.observe(seat, 3) for r in references]))
        bids = [np.where(vector.legal_mask(seat) > 0, random.random((len(seeds), 13)), -1).argmax(axis=1) + 1 for seat in (0, 1)]
        vector.step(*bids)
        for game, reference in enumerate(references):
            reference.step(int(bids[0][game]), int(bids[1][game]))


def test_positions_take_an_explicit_order():
    hands = np.zeros((1, 2, 13), dtype=bool)
    hands[0, :, :3] = True
    unrevealed = np.zeros((1, 13), dtype=bool)
    unrevealed[0, [0, 4]] = True
    environment = VectorGOPSEnvironment.from_positions(5, 3, hands, unrevealed, [3], [0], [[0, 0]], order=[[5, 1]])
    np.testing.assert_allclose(environment.observe(0, 3)[0, 60:63], [1.0, 0.2, 0.0], rtol=1e-6)
    np.testing.assert_array_equal(decode_order(environment.observe(0, 3), 5, 3), [[5, 1]])
    with pytest.raises(ValueError, match="each unrevealed prize once"):
        VectorGOPSEnvironment.from_positions(5, 3, hands, unrevealed, [3], [0], [[0, 0]], order=[[5, 2]])
    assert order_of(order_code((5, 1, 13))) == (5, 1, 13)


def test_prize_orders():
    assert check_order("open") == "open" and order_version("open") == 3 and order_version("hidden") == 2
    with pytest.raises(ValueError, match="prize order"):
        check_order("peek")
    with pytest.raises(ValueError, match="observation version 3"):
        ValueIterationConfig(order="open", observation_version=2)
    with pytest.raises(ValueError, match="observation version 3"):
        ValueIterationConfig(order="hidden", observation_version=3)


@pytest.mark.parametrize("ties", ["carry", "discard"])
def test_known_order_equilibrium_is_unexploitable_and_the_hidden_one_is_not(ties: str):
    open_equilibrium = OrderedSolverAgent(OrderedSolver(4, ties=ties))
    hidden_equilibrium = ExactSolverAgent(ExactSolver(4, ties=ties))
    assert abs(best_response(open_equilibrium, 4, ties=ties, order="open").value) < 1e-9
    assert best_response(hidden_equilibrium, 4, ties=ties, order="open").value > 0.01
    assert abs(OrderedSolver(4, ties=ties).value(15, 15, (1, 2, 3, 4), 0, 0)) < 1e-12  # symmetric


def test_ordered_solver_matches_a_fixed_deal():
    # One card each: the known prize settles it.
    solver = OrderedSolver(3)
    assert solver.value(0b100, 0b001, (2,), 0, 0) == 1.0
    assert solver.value(0b001, 0b001, (2,), 1, -1) == -1.0
    with pytest.raises(ValueError, match="face-down"):
        solver.strategy(0b011, 0b011, (), 3, 0)


class _ExactOpenValues(torch.nn.Module):
    """A stand-in value network whose values are the exact known-order equilibrium values (4 cards)."""

    def __init__(self, deck_size: int):
        super().__init__()
        self.deck_size = deck_size
        self.solver = OrderedSolver(deck_size)

    def forward(self, observations):
        values = []
        maximum = self.deck_size * (self.deck_size + 1) // 2
        for row in observations.double().numpy():
            if not row[:13].any():
                values.append(0.0)
                continue
            own, rival = (int((row[start : start + 13] > 0.5).astype(np.int64) @ _BITS) for start in (0, 13))
            cards = own.bit_count()
            order = (int(np.argmax(row[39:52])) + 1, *(int(round(v * self.deck_size)) for v in row[60 : 60 + cards - 1]))
            margin = int(round((row[53] - row[54]) * maximum))
            values.append(self.solver.value(own, rival, order, int(round(row[52] * maximum)), margin))
        return None, torch.tensor(values)


def test_search_over_exact_known_order_values_is_unexploitable():
    agent = ValueSearchAgent(_ExactOpenValues(4), "win_loss", torch.device("cpu"), observation_version=3)
    assert agent.open_order
    assert abs(best_response(agent, 4, order="open").value) < 1e-6
    endgame = ValueSearchAgent(_ExactOpenValues(4), "win_loss", torch.device("cpu"), observation_version=3, endgame_cards=3, endgame_tiebreak=0.0)
    assert abs(best_response(endgame, 4, order="open").value) < 1e-6


def test_a_hidden_league_refuses_open_hand_agents(tmp_path: Path):
    agent = ValueSearchAgent(_ExactOpenValues(4), "win_loss", torch.device("cpu"), observation_version=3, name="open")
    random = HEURISTICS["random"](0)
    with pytest.raises(ValueError, match="open league"):
        run_league([agent, random], 10, 1, tmp_path, deck_size=4, bootstrap_samples=0, progress=None)
    run_league([agent, random], 20, 1, tmp_path, deck_size=4, bootstrap_samples=0, progress=None, order="open")
    report = json.loads((tmp_path / "league.json").read_text(encoding="utf-8"))
    assert report["prizeOrder"] == "open"
    assert "prize order: open" in (tmp_path / "league.md").read_text(encoding="utf-8")


# --------------------------------------------------------------------------- fixture and shipped tiers

from training.gops_rl.contracts import OPEN_FIXTURE, OPEN_FOLDERS, TIER_MODELS, open_fixture  # noqa: E402
from training.gops_rl.export import _sha256  # noqa: E402
from training.gops_rl.search import checkpoint_order  # noqa: E402
from training.gops_rl.tiers import export_tiers, load_tier  # noqa: E402


def test_open_fixture_is_up_to_date():
    # Regenerate with `python -m training.gops_rl write-fixtures` after re-exporting the open-hand tiers.
    expected = json.loads(OPEN_FIXTURE.read_text(encoding="utf-8"))
    fresh = json.loads(json.dumps(open_fixture()))
    assert expected["matches"] == fresh["matches"]
    assert expected["endgames"] == fresh["endgames"]
    assert [(e["deckSize"], e["ties"], e["file"], e["sha256"]) for e in expected["experts"]] == [
        (e["deckSize"], e["ties"], e["file"], e["sha256"]) for e in fresh["experts"]
    ]
    for old_expert, new_expert in zip(expected["experts"], fresh["experts"], strict=True):
        for old_game, new_game in zip(old_expert["games"], new_expert["games"], strict=True):
            for old_round, new_round in zip(old_game["rounds"], new_game["rounds"], strict=True):
                assert old_round["cards"] == new_round["cards"] and old_round["bid"] == new_round["bid"]
                # The mixed strategy comes from an LP over float32 values, which drift ~1e-6 across CPUs.
                np.testing.assert_allclose(old_round["strategy"], new_round["strategy"], atol=1e-5)


@pytest.mark.parametrize(("deck_size", "ties"), list(OPEN_FOLDERS))
def test_shipped_open_folders_match_their_manifests(deck_size: int, ties: str):
    folder = TIER_MODELS / OPEN_FOLDERS[(deck_size, ties)]
    if not (folder / "manifest.json").exists():
        pytest.skip("open-hand tiers not exported yet")
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    assert manifest.get("deckSize", 13) == deck_size and manifest.get("ties", "carry") == ties and manifest["prizeOrder"] == "open"
    for entry in manifest["models"]:
        assert _sha256(folder / entry["file"]) == entry["sha256"]
        agent = load_tier(folder / entry["file"])
        assert (entry["observationVersion"] == 3) == (entry["difficulty"] == "expert")
        if entry["difficulty"] == "expert":
            assert agent.open_order and agent.observation_version == 3


def test_export_refuses_a_hidden_order_checkpoint(tmp_path: Path):
    checkpoint = ROOT / "training" / "releases" / "value-deck7-i60.pt"
    assert checkpoint_order(checkpoint) == "hidden"
    config = json.loads((ROOT / "training" / "configs" / "tiers-quick7.json").read_text(encoding="utf-8"))
    config["prizeOrder"] = "open"
    path = tmp_path / "tiers.json"
    path.write_text(json.dumps(config), encoding="utf-8")
    with pytest.raises(ValueError, match="hidden prize order, not open"):
        export_tiers(path, tmp_path / "out")
