import json

import numpy as np
import pytest

from training.gops_rl.contracts import MATCH_FIXTURE, OBSERVATION_FIXTURE, observation_fixture
from training.gops_rl.environment import GOPSEnvironment, clinch_need, observation_size
from training.gops_rl.vector_env import VectorGOPSEnvironment

FIXTURE = json.loads(OBSERVATION_FIXTURE.read_text(encoding="utf-8"))
MATCH = json.loads(MATCH_FIXTURE.read_text(encoding="utf-8"))


def test_fixture_is_up_to_date():
    # Regenerate with `python -m training.gops_rl write-fixtures` after an intentional change.
    assert observation_fixture() == FIXTURE


def test_vector_env_reproduces_the_fixture_and_v2_extends_v1():
    environment = VectorGOPSEnvironment()
    environment.reset(np.asarray([MATCH["seed"]]))
    for expected, human_bid, bot_bid in zip(FIXTURE["rounds"], MATCH["humanBids"], MATCH["botBids"], strict=True):
        v1, v2 = environment.observe(1, 1)[0], environment.observe(1, 2)[0]
        assert v1.shape == (observation_size(1),) and v2.shape == (observation_size(2),)
        np.testing.assert_array_equal(v1, np.asarray(expected["bot"]["v1"], dtype=np.float32))
        np.testing.assert_array_equal(v2, np.asarray(expected["bot"]["v2"], dtype=np.float32))
        np.testing.assert_array_equal(v2[:56], v1)
        environment.step(human_bid, bot_bid)


def test_v2_features_by_hand():
    environment = GOPSEnvironment()
    environment.reset(MATCH["seed"])
    for human_bid, bot_bid in zip(MATCH["humanBids"][:7], MATCH["botBids"][:7], strict=True):
        environment.step(human_bid, bot_bid)
    state = environment.state
    # Round 7 (7 vs 7) tied, so a pot is carried into round 8.
    assert state.carried_pot > 0
    human, bot = state.scores
    in_play = 91 - human - bot
    bot_view = environment.observe(1, 2)
    assert bot_view[56] == np.float32((bot - human) / 91)
    assert bot_view[57] == np.float32(in_play / 91)
    assert bot_view[58] == np.float32((state.carried_pot + state.current_prize) / in_play)
    assert bot_view[59] == np.float32(clinch_need(bot, human, in_play) / 91)
    human_view = environment.observe(0, 2)
    assert human_view[56] == -bot_view[56] and human_view[57] == bot_view[57]


def test_clinch_need():
    assert clinch_need(0, 0, 91) == 46  # 46 of 91 is a strict majority
    assert clinch_need(46, 0, 45) == 0  # already clinched
    assert clinch_need(40, 10, 41) == 6  # 46 vs at most 45
    assert clinch_need(0, 50, 41) == 46  # more than the 41 left: cannot clinch


def test_search_fixture_is_up_to_date():
    # The web search must reproduce these strategies (plan 2.1). Regenerate with `write-fixtures`.
    # The fixture names the committed .gmlp by hash, so re-exporting it means regenerating this.
    from training.gops_rl.contracts import SEARCH_FIXTURE, search_fixture

    committed = json.loads(SEARCH_FIXTURE.read_text(encoding="utf-8"))
    fresh = search_fixture()
    assert {key: value for key, value in fresh.items() if key != "cases"} == {key: value for key, value in committed.items() if key != "cases"}
    assert len(fresh["cases"]) == len(committed["cases"]) == 50
    assert {case["round"] for case in committed["cases"]} == set(range(1, 14))
    assert any(case["carried"] > 0 for case in committed["cases"])
    for new, old in zip(fresh["cases"], committed["cases"], strict=True):
        for key in ("round", "own", "rival", "unrevealed", "prize", "carried", "ownScore", "rivalScore", "observation", "cards"):
            assert new[key] == old[key]
        # Loose enough for float32 BLAS differences between machines (CI runs on Linux).
        np.testing.assert_allclose(new["matrix"], old["matrix"], atol=1e-6)
        np.testing.assert_allclose(new["strategy"], old["strategy"], atol=1e-4)
        assert abs(new["value"] - old["value"]) < 1e-6
        assert sum(new["strategy"]) == pytest.approx(1.0)


def test_endgame_fixture_is_up_to_date():
    # The web endgame solver must reproduce these (plan 2.2). Regenerate with `write-fixtures`.
    from training.gops_rl.contracts import ENDGAME_FIXTURE, endgame_fixture

    committed = json.loads(ENDGAME_FIXTURE.read_text(encoding="utf-8"))
    fresh = endgame_fixture()
    assert {key: value for key, value in fresh.items() if key != "cases"} == {key: value for key, value in committed.items() if key != "cases"}
    assert len(fresh["cases"]) == len(committed["cases"])
    assert any(case["decided"] for case in committed["cases"]) and not all(case["decided"] for case in committed["cases"])
    for new, old in zip(fresh["cases"], committed["cases"], strict=True):
        for key in ("reward", "tiebreak", "round", "own", "rival", "unrevealed", "pot", "margin", "decided", "cards"):
            assert new[key] == old[key]
        # Exact arithmetic (no BLAS), so only rounding-level slack.
        np.testing.assert_allclose(new["strategy"], old["strategy"], atol=1e-9)
        assert abs(new["value"] - old["value"]) < 1e-12
        assert sum(new["strategy"]) == pytest.approx(1.0)
