import json
from pathlib import Path

import numpy as np
import pytest

from training.gops_rl.environment import GOPSEnvironment, shuffled_prizes
from training.gops_rl.vector_env import VectorGOPSEnvironment, benchmark, mulberry32_shuffles

FIXTURE = json.loads((Path(__file__).parents[2] / "contracts/fixtures/seed-42-match.json").read_text())


def test_vectorized_shuffle_matches_reference_and_fixture():
    seeds = np.random.default_rng(0).integers(0, 2**32, size=200, dtype=np.uint64)
    seeds[:3] = [FIXTURE["seed"], 0, 2**32 - 1]
    for deck_size in (2, 7, 13):
        batch = mulberry32_shuffles(seeds, deck_size)
        for row, seed in enumerate(seeds):
            assert batch[row].tolist() == shuffled_prizes(int(seed), deck_size)
    assert mulberry32_shuffles(np.asarray([FIXTURE["seed"]]))[0].tolist() == FIXTURE["prizeOrder"]


def test_seed_42_fixture():
    environment = VectorGOPSEnvironment()
    environment.reset(np.asarray([FIXTURE["seed"]]))
    for human_bid, bot_bid in zip(FIXTURE["humanBids"], FIXTURE["botBids"], strict=True):
        environment.step(np.asarray([human_bid]), np.asarray([bot_bid]))
    expected = FIXTURE["expected"]
    assert environment.complete
    assert environment.scores[0].tolist() == [expected["humanScore"], expected["botScore"]]
    assert environment.carried_pot[0] == expected["carriedPot"]
    assert environment.reward(0)[0] == pytest.approx(3 / 91)
    assert environment.reward(1)[0] == pytest.approx(-3 / 91)


@pytest.mark.parametrize("deck_size", [2, 5, 13])
def test_random_games_match_reference_step_by_step(deck_size):
    games = 64
    random = np.random.default_rng(deck_size)
    seeds = random.integers(0, 2**32, size=games, dtype=np.uint64)
    references = [GOPSEnvironment(deck_size) for _ in range(games)]
    for reference, seed in zip(references, seeds, strict=True):
        reference.reset(int(seed))
    vector = VectorGOPSEnvironment(deck_size)
    vector.reset(seeds)
    seats = random.integers(0, 2, size=games)

    for _ in range(deck_size):
        assert vector.round_number == references[0].state.round_number
        assert vector.current_prize.tolist() == [reference.state.current_prize for reference in references]
        for player in (0, 1):
            np.testing.assert_array_equal(vector.observe(player), np.stack([r.observe(player) for r in references]))
            np.testing.assert_array_equal(vector.legal_mask(player), np.stack([r.legal_mask(player) for r in references]))
        mixed = np.stack([reference.observe(int(seat)) for reference, seat in zip(references, seats, strict=True)])
        np.testing.assert_array_equal(vector.observe(seats), mixed)

        masks = vector.legal_mask(0), vector.legal_mask(1)
        # Force plenty of ties so carried pots are exercised.
        bids_zero = np.where(masks[0] > 0, random.random(masks[0].shape), -1).argmax(axis=1) + 1
        copy = (random.random(games) < 0.4) & (masks[1][np.arange(games), bids_zero - 1] > 0)
        bids_one = np.where(copy, bids_zero, np.where(masks[1] > 0, random.random(masks[1].shape), -1).argmax(axis=1) + 1)
        vector.step(bids_zero, bids_one)
        for reference, bid_zero, bid_one in zip(references, bids_zero, bids_one, strict=True):
            reference.step(int(bid_zero), int(bid_one))
        assert vector.scores.tolist() == [list(reference.state.scores) for reference in references]
        assert vector.carried_pot.tolist() == [reference.state.carried_pot for reference in references]

    assert vector.complete and all(reference.state.complete for reference in references)
    for player in (0, 1):
        assert vector.reward(player).tolist() == pytest.approx([reference.reward(player) for reference in references])
    assert vector.reward(seats).tolist() == pytest.approx([r.reward(int(s)) for r, s in zip(references, seats, strict=True)])
    for game, reference in enumerate(references):
        assert [tuple(bids) for bids in vector.bids[game].tolist()] == [transition.bids for transition in reference.state.history]


def test_final_tie_leaves_full_pot_unawarded():
    environment = VectorGOPSEnvironment()
    environment.reset(np.asarray([9, 10]))
    for bid in range(1, 14):
        environment.step(bid, bid)
    assert environment.scores.tolist() == [[0, 0], [0, 0]]
    assert environment.carried_pot.tolist() == [91, 91]
    assert environment.reward(0).tolist() == [0.0, 0.0]


def test_invalid_bids_are_rejected_without_advancing():
    environment = VectorGOPSEnvironment(5)
    environment.reset(np.asarray([1, 2, 3]))
    with pytest.raises(ValueError, match="player 0 in game 1"):
        environment.step(np.asarray([1, 6, 1]), np.asarray([1, 1, 1]))
    environment.step(np.asarray([2, 2, 2]), np.asarray([3, 3, 3]))
    with pytest.raises(ValueError, match="player 1 in game 2"):
        environment.step(np.asarray([1, 1, 1]), np.asarray([1, 1, 3]))
    assert environment.round_number == 2
    assert environment.legal_mask(1).sum(axis=1).tolist() == [4, 4, 4]


def test_completed_games_cannot_be_observed_or_stepped():
    environment = VectorGOPSEnvironment(2)
    with pytest.raises(RuntimeError):
        environment.observe(0)
    environment.reset(np.asarray([5]))
    environment.step(1, 2)
    environment.step(2, 1)
    with pytest.raises(RuntimeError):
        environment.observe(0)
    with pytest.raises(RuntimeError):
        environment.step(1, 1)
    assert environment.view().current_prize.tolist() == [0]


def test_benchmark_reports_rates():
    result = benchmark(games=64, deck_size=5, reference_games=16)
    assert result["vectorGamesPerSecond"] > 0 and result["referenceGamesPerSecond"] > 0
