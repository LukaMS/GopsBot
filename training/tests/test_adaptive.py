"""Echo's Python twin (plan 6.11): ``adaptive.py`` and the teach-then-punish runs in ``echo_probe.py``."""

import json

import numpy as np
import pytest
import torch

from training.gops_rl.adaptive import (
    DEFAULT_ECHO_MODEL,
    FLOOR,
    HABITS,
    PROFILE_DECAY,
    PROFILE_MATCHES,
    AdaptiveOpponentModel,
    AdaptiveSearchAgent,
    BidContext,
    HabitHypothesis,
    MatchRecord,
    PlayerProfile,
    echo_from_history,
    load_echo,
    match_bids,
    player_bids,
    write_history,
)
from training.gops_rl.agents import HEURISTICS, reseed
from training.gops_rl.contracts import ADAPTIVE_FIXTURE, TIER_MODELS, adaptive_fixture
from training.gops_rl.echo_probe import _deal_seeds, echo_runs, play_match, play_runs, render_runs_markdown, teach
from training.gops_rl.exploit import default_hypotheses
from training.gops_rl.league_eval import parse_agent_spec
from training.gops_rl.tiers import load_tier

needs_models = pytest.mark.skipif(not DEFAULT_ECHO_MODEL.exists(), reason="tier models not present")


def _record(prizes, player, rival) -> MatchRecord:
    return MatchRecord(tuple(prizes), tuple(zip(player, rival)))


def _hoarder_history(matches: int, seed: int = 5) -> list[MatchRecord]:
    """A hoarder (lowest card on pots under 9, highest on the rest) against a random bidder, newest first."""
    random = np.random.default_rng(seed)
    records = []
    for _ in range(matches):
        prizes = [int(p) for p in random.permutation(13) + 1]
        hand, rival_hand = list(range(1, 14)), list(range(1, 14))
        player, rival, carried = [], [], 0
        for prize in prizes:
            bid = max(hand) if prize + carried >= 9 else min(hand)
            answer = int(random.choice(rival_hand))
            hand.remove(bid)
            rival_hand.remove(answer)
            player.append(bid)
            rival.append(answer)
            carried = carried + prize if bid == answer else 0
        records.insert(0, _record(prizes, player, rival))
    return records


def test_match_bids_skip_the_forced_last_card_and_rounds_after_a_clinch():
    prizes = list(range(13, 0, -1))
    # The player wins 13 + 12 + 11 + 10 = 46 with 45 left: clinched after round 4.
    player = list(range(13, 0, -1))
    rival = list(range(12, 0, -1)) + [13]
    bids = match_bids(_record(prizes, player, rival), 0.5)
    assert [bid.context.prize for bid in bids] == [13, 12, 11, 10]
    assert all(bid.weight == 0.5 for bid in bids)
    first = bids[0].context
    assert first.rival_cards == tuple(range(1, 14)) and first.unrevealed == tuple(range(1, 13)) and first.carried == 0

    # Level all the way: every round but the forced 13th counts, and ties carry.
    level = match_bids(_record(prizes, list(range(1, 14)), list(range(1, 14))), 1.0)
    assert len(level) == 12
    assert level[1].context.carried == 13 and level[2].context.carried == 25

    with pytest.raises(ValueError):
        match_bids(_record(prizes, [1, 1] + list(range(3, 14)), list(range(1, 14))), 1.0)


def test_player_bids_weigh_older_matches_less_and_keep_the_latest_fifty():
    history = _hoarder_history(3)
    bids = player_bids(history)
    weights = sorted({bid.weight for bid in bids})
    assert weights == pytest.approx([PROFILE_DECAY**2, PROFILE_DECAY, 1.0])
    # Oldest first: the newest match's bids are last.
    assert bids[-1].weight == 1.0 and bids[0].weight == pytest.approx(PROFILE_DECAY**2)
    long = _hoarder_history(PROFILE_MATCHES + 5)
    assert min(bid.weight for bid in player_bids(long)) == pytest.approx(PROFILE_DECAY ** (PROFILE_MATCHES - 1))
    # An illegal record is skipped, not fatal.
    broken = _record(list(range(1, 14)), [5] * 13, list(range(1, 14)))
    assert len(player_bids([broken] + history)) == len(bids)


def test_habits_guess_uniformly_then_learn_and_forget_the_match_in_progress():
    habit = HabitHypothesis(HABITS[2])
    hand = (1, 4, 7, 10, 13)
    position = BidContext(hand, 2, 0, (5, 8, 11, 12))
    np.testing.assert_allclose(habit.predict(position), np.full(5, 0.2))
    for _ in range(6):
        habit.add(position, 1, 1.0)
    habit.settle()
    learned = habit.predict(position)
    assert learned.argmax() == 0 and learned[0] > 0.8 and learned.sum() == pytest.approx(1)
    twin = habit.fork()
    twin.add(position, 13, 1.0)
    twin.add(position, 13, 1.0)
    assert twin.size == 8 and habit.size == 6
    assert twin.predict(position)[4] > learned[4]
    twin.reset()
    np.testing.assert_allclose(twin.predict(position), learned)
    with pytest.raises(ValueError):
        habit.add(position, 2, 1.0)


def test_profile_keeps_the_equilibrium_share_and_a_floor_and_finds_the_habit():
    hypotheses = default_hypotheses()
    empty = PlayerProfile(hypotheses, 0.02, [])
    assert empty.priors.sum() == pytest.approx(1)
    equilibrium = [i for i, h in enumerate(hypotheses) if h.kind == "equilibrium"][0]
    assert empty.priors[equilibrium] == pytest.approx(0.3)

    hoarder = PlayerProfile(hypotheses, 0.02, player_bids(_hoarder_history(6)))
    assert hoarder.priors.sum() == pytest.approx(1)
    assert hoarder.priors[equilibrium] == pytest.approx(0.3)
    assert np.isnan(hoarder.evidence[equilibrium])
    habits = hoarder.priors[len(hypotheses):]
    assert habits.sum() > 0.5
    # Every file hypothesis keeps at least its floor share.
    floor = 0.7 * FLOOR * (np.asarray([h.prior for h in hypotheses]) / sum(h.prior for h in hypotheses)) / 0.9
    learnable = np.asarray([h.kind != "equilibrium" for h in hypotheses])
    assert np.all(hoarder.priors[: len(hypotheses)][learnable] >= floor[learnable] * (1 - 1e-9))

    # An exact prize-matcher (every round tied, so pots carry) lands on the face-value hypothesis that ignores the carry.
    prizes = [7, 2, 11, 5, 13, 1, 9, 4, 12, 3, 8, 6, 10]
    matcher = PlayerProfile(hypotheses, 0.02, player_bids([_record(prizes, prizes, prizes)] * 3))
    best = int(np.argmax(matcher.priors))
    assert hypotheses[best].kind == "value" and hypotheses[best].prize_weight == 1.0
    assert hypotheses[best].carry_weight == 0.0 and hypotheses[best].offset == 0.0


@needs_models
def test_adaptive_fixture_is_up_to_date():
    # Regenerate with `python -m training.gops_rl write-fixtures`; the web test replays it.
    expected = json.loads(ADAPTIVE_FIXTURE.read_text(encoding="utf-8"))
    fresh = adaptive_fixture()
    assert (expected["file"], expected["sha256"], expected["history"]) == (fresh["file"], fresh["sha256"], fresh["history"])
    assert expected["profile"]["bids"] == fresh["profile"]["bids"]
    np.testing.assert_allclose(expected["profile"]["priors"], fresh["profile"]["priors"], atol=1e-12)
    for old, new in zip(expected["games"], fresh["games"], strict=True):
        for a, b in zip(old["rounds"], new["rounds"], strict=True):
            assert (a["bid"], a["rivalBid"]) == (b["bid"], b["rivalBid"])
            np.testing.assert_allclose(a["strategy"], b["strategy"], atol=1e-6)
    # The fixture covers learned habits that matter: Echo's budget grows well past the start.
    assert max(r["budget"] for game in expected["games"] for r in game["rounds"]) > 0.5


@needs_models
def test_echo_with_nothing_learned_plays_exactly_as_the_expert():
    echo, expert = load_echo(seed=3), load_tier(TIER_MODELS / "expert-v2.gmlp", seed=3)
    assert isinstance(echo, AdaptiveSearchAgent) and echo.learn([]) is None
    rival = HEURISTICS["noisy-match"](4)
    schedule = [rival, rival]
    margins, _ = play_runs(echo, schedule, [0, 1], seed=8, learn=False)
    for match in range(2):
        reseed(expert, 8 * 31 + match)
        reseed(rival, 8 * 37 + match)
        _, expert_margins = play_match(expert, rival, _deal_seeds(8, match, [0, 1]))
        np.testing.assert_array_equal(margins[:, match], expert_margins)


@needs_models
def test_echo_learns_within_a_match_and_forgets_at_the_next():
    echo = load_echo(seed=2)
    profile = echo.learn(_hoarder_history(2))
    assert profile is not None and isinstance(echo.opponent_model, AdaptiveOpponentModel)
    history_size = profile.habits[0].size

    play_match(echo, HEURISTICS["hoarder"](0), _deal_seeds(1, 0, [0, 1]))
    model = echo.opponent_model
    # 12 of the 13 bids reach the habits (the last one is seen only when the next match starts).
    assert all(habit.size == history_size + 12 for game in model.habits for habit in game)
    assert profile.habits[0].size == history_size
    play_match(echo, HEURISTICS["hoarder"](0), _deal_seeds(1, 1, [0, 1]))
    assert all(habit.size == history_size + 12 for game in model.habits for habit in game)


@needs_models
def test_a_learned_hoarder_costs_the_hoarder_more_than_the_expert_takes():
    _, margins = teach(HEURISTICS["hoarder"](0), 4, seed=6110)
    # Match 1 is the Expert's (nothing learned yet); once Echo knows the habit it takes much more.
    assert np.mean(margins[1:]) < margins[0] - 10


@needs_models
def test_history_files_are_echo_specs(tmp_path):
    path = tmp_path / "history.json"
    write_history(path, DEFAULT_ECHO_MODEL, _hoarder_history(2), teacher="hoarder")
    agent = parse_agent_spec(f"echo:{path}", torch.device("cpu"), 1)[0]
    assert isinstance(agent, AdaptiveSearchAgent) and agent.profiles and agent.profiles[0].bids == len(player_bids(_hoarder_history(2)))
    named = echo_from_history(path, name="taught")
    assert named.name == "taught"
    with pytest.raises(ValueError):
        agent.learn_each([_hoarder_history(1), []])


@needs_models
def test_echo_runs_report_both_bots_on_the_same_deals():
    report = echo_runs("hoarder", "noisy-match", 1, 1, 2, seed=3, workers=1)
    assert report["perMatch"][0]["echo"] == report["perMatch"][0]["expert"]  # nothing learned before match 1
    assert report["punishing"]["echo"]["games"] == 2 and report["wholeRun"]["expert"]["games"] == 4
    assert "Punishing" in render_runs_markdown(report)
