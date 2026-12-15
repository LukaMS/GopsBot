"""Quick games (plan 6.7): 9- and 7-card deals with their own tiers."""

import json
from pathlib import Path

import numpy as np
import pytest

from training.gops_rl.contracts import QUICK_DECKS, QUICK_FIXTURE, TIER_MODELS, quick_fixture
from training.gops_rl.environment import GOPSEnvironment
from training.gops_rl.export import _sha256
from training.gops_rl.search import checkpoint_deck_size
from training.gops_rl.tiers import PersonaAgent, export_tiers, load_tier

ROOT = Path(__file__).parents[2]
QUICK_SHIPPED = all((TIER_MODELS / f"quick{deck}" / "manifest.json").exists() for deck in QUICK_DECKS)


def test_quick_matches_score_like_the_full_game():
    environment = GOPSEnvironment(7)
    environment.reset(7)
    for human, bot in zip([1, 2, 3, 4, 5, 6, 7], [7, 2, 1, 4, 3, 6, 5], strict=True):
        environment.step(human, bot)
    state = environment.state
    assert state.complete and state.round_number == 7
    assert sum(state.scores) + state.carried_pot == 28


def test_quick_fixture_is_up_to_date():
    # Regenerate with `python -m training.gops_rl write-fixtures` after re-exporting the quick tiers.
    expected = json.loads(QUICK_FIXTURE.read_text(encoding="utf-8"))
    fresh = quick_fixture()
    assert expected["matches"] == json.loads(json.dumps(fresh["matches"]))
    assert [(e["deckSize"], e["file"], e["sha256"]) for e in expected["experts"]] == [(e["deckSize"], e["file"], e["sha256"]) for e in fresh["experts"]]
    for old_expert, new_expert in zip(expected["experts"], fresh["experts"], strict=True):
        for old_game, new_game in zip(old_expert["games"], new_expert["games"], strict=True):
            for old, new in zip(old_game["rounds"], new_game["rounds"], strict=True):
                assert (old["bid"], old["rivalBid"]) == (new["bid"], new["rivalBid"])
                np.testing.assert_allclose(old["strategy"], new["strategy"], atol=1e-6)
                assert abs(old["budget"] - new["budget"]) < 1e-6


@pytest.mark.skipif(not QUICK_SHIPPED, reason="quick tiers not exported")
@pytest.mark.parametrize("deck_size", QUICK_DECKS)
def test_shipped_quick_tiers_match_their_manifest_and_deck(deck_size):
    folder = TIER_MODELS / f"quick{deck_size}"
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["deckSize"] == deck_size
    assert [entry["difficulty"] for entry in manifest["models"]] == ["beginner", "casual", "skilled", "expert"]
    for entry in manifest["models"]:
        path = folder / entry["file"]
        assert _sha256(path) == entry["sha256"]
        assert entry["modelVersion"].endswith(f"-deck{deck_size}")
        if path.suffix == ".json":
            assert b"\r" not in path.read_bytes()
    expert = next(entry for entry in manifest["models"] if entry["difficulty"] == "expert")
    from training.gops_rl.mlp_format import read_gmlp

    search = read_gmlp(folder / expert["file"]).header["search"]
    assert search["deckSize"] == deck_size
    assert np.asarray(search["openings"]).shape == (deck_size, deck_size)
    assert np.asarray(search["openingMatrices"]).shape == (deck_size, deck_size, deck_size)
    assert isinstance(load_tier(folder / manifest["models"][0]["file"]), PersonaAgent)


def test_export_refuses_policies_and_checkpoints_for_another_deck(tmp_path):
    config = {"deckSize": 9, "tiers": {"beginner": {"engine": "policy", "checkpoint": "training/releases/ppo-deck13-u350.pt"}}}
    path = tmp_path / "config.json"
    path.write_text(json.dumps(config), encoding="utf-8")
    with pytest.raises(ValueError, match="13-card game"):
        export_tiers(path, tmp_path / "out")
    config["tiers"]["beginner"] = {"engine": "exploit", "checkpoint": str(ROOT / "training/releases/value-deck13-i120.pt"), "exploitation": 1.0, "safety": 0.1}
    path.write_text(json.dumps(config), encoding="utf-8")
    with pytest.raises(ValueError, match="trained on 13 cards, not 9"):
        export_tiers(path, tmp_path / "out")
    assert checkpoint_deck_size(ROOT / "training/releases/value-deck13-i120.pt") == 13
