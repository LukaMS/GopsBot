import json
from pathlib import Path

import numpy as np
import pytest
import torch

from training.gops_rl.agents import NoisyMatchAgent
from training.gops_rl.contracts import TIER_FIXTURE, TIER_MODELS, tier_fixture
from training.gops_rl.exploit import ExploitingSearchAgent
from training.gops_rl.league_eval import parse_agent_spec
from training.gops_rl.mlp_format import decode_gmlp
from training.gops_rl.model import ActorCritic
from training.gops_rl.tiers import (
    Persona,
    PersonaAgent,
    TierPolicyAgent,
    export_tiers,
    load_tier,
    model_from_weights,
    persona_probabilities,
    read_persona,
    write_persona,
)
from training.gops_rl.mlp_format import encode_gmlp
from training.gops_rl.vector_env import VectorGOPSEnvironment

RELEASES = Path(__file__).parents[2] / "training/releases"


def _positions(games: int = 64, seed: int = 3):
    """Positions after a few random rounds, with some forced ties so pots carry."""
    random = np.random.default_rng(seed)
    environment = VectorGOPSEnvironment()
    environment.reset(random.integers(1, 2**31, size=games).astype(np.uint64))
    for _ in range(int(random.integers(1, 9))):
        own = np.asarray([random.choice(np.nonzero(environment.hands[g, 0])[0]) + 1 for g in range(games)])
        rival = np.asarray([random.choice(np.nonzero(environment.hands[g, 1])[0]) + 1 for g in range(games)])
        tie = random.random(games) < 0.3
        rival = np.where(tie & environment.hands[np.arange(games), 1, own - 1], own, rival)
        environment.step(own, rival)
    return environment


def test_persona_probabilities_are_distributions_with_the_waste_on_top():
    environment = _positions()
    state, mask = environment.view(), environment.legal_mask(0)
    plain = persona_probabilities(Persona(1.5, 0.5, 0.0, 3), mask, state.current_prize, state.carried_pot)
    wasteful = persona_probabilities(Persona(1.5, 0.5, 0.4, 3), mask, state.current_prize, state.carried_pot)
    for probabilities in (plain, wasteful):
        np.testing.assert_allclose(probabilities.sum(axis=1), 1.0, atol=1e-12)
        assert np.all(probabilities[mask <= 0] == 0)
    # Without waste the persona is exactly noisy-match with the same noise and carry weight.
    noisy = NoisyMatchAgent(noise=1.5, carry_weight=0.5)
    np.testing.assert_allclose(plain, noisy.action_probabilities(None, mask, state, None), atol=1e-12)
    top = np.cumsum((mask > 0)[:, ::-1], axis=1)[:, ::-1] <= 3
    np.testing.assert_allclose(wasteful, 0.6 * plain + 0.4 * ((mask > 0) & top) / ((mask > 0) & top).sum(axis=1, keepdims=True), atol=1e-12)


def test_persona_validation_and_file_round_trip(tmp_path):
    with pytest.raises(ValueError):
        Persona(noise=0)
    with pytest.raises(ValueError):
        Persona(waste=1.5)
    with pytest.raises(ValueError):
        Persona(waste_cards=0)
    persona = Persona(2.5, 0.25, 0.2, 4)
    write_persona(persona, tmp_path / "p.json")
    assert read_persona(tmp_path / "p.json") == persona
    (tmp_path / "bad.json").write_text(json.dumps({"format": "other", "formatVersion": 1, "persona": persona.to_json()}))
    with pytest.raises(ValueError):
        read_persona(tmp_path / "bad.json")


def test_persona_offset_shifts_the_aim_and_is_optional_in_files(tmp_path):
    environment = _positions()
    state, mask = environment.view(), environment.legal_mask(0)
    # Aiming at prize + carry + 0.7 is the same as aiming at (prize + 0.7) + carry without an offset.
    shifted = persona_probabilities(Persona(0.8, 0.5, 0.1, 2, offset=0.7), mask, state.current_prize, state.carried_pot)
    moved = persona_probabilities(Persona(0.8, 0.5, 0.1, 2), mask, state.current_prize + 0.7, state.carried_pot)
    np.testing.assert_allclose(shifted, moved, atol=1e-12)
    assert not np.allclose(shifted, persona_probabilities(Persona(0.8, 0.5, 0.1, 2), mask, state.current_prize, state.carried_pot))
    # Without an offset a file keeps its pre-6.12 bytes; with one it round-trips.
    assert "offset" not in Persona(2.0).to_json()
    assert Persona.from_json({"noise": 2.0, "carryWeight": 0.5, "waste": 0.1, "wasteCards": 2}).offset == 0
    persona = Persona(0.4, 0.5, 0.0, 2, offset=0.45)
    write_persona(persona, tmp_path / "offset.json")
    assert read_persona(tmp_path / "offset.json") == persona
    with pytest.raises(ValueError):
        Persona(offset=float("nan"))


def test_policy_tier_mixes_temperature_and_persona():
    torch.manual_seed(0)
    weights = decode_gmlp(encode_gmlp(ActorCritic(16, 60, "tanh", 2)))
    environment = _positions()
    state, mask = environment.view(), environment.legal_mask(0)
    observations = environment.observe(0, 2)
    persona = Persona(2.0, 0.5, 0.2, 3)
    plain = TierPolicyAgent(weights).action_probabilities(observations, mask, state, None)
    hot = TierPolicyAgent(weights, temperature=2.0).action_probabilities(observations, mask, state, None)
    mixed = TierPolicyAgent(weights, 2.0, persona, 0.3).action_probabilities(observations, mask, state, None)
    expected = 0.7 * hot + 0.3 * persona_probabilities(persona, mask, state.current_prize, state.carried_pot)
    np.testing.assert_allclose(mixed, expected, atol=1e-12)
    np.testing.assert_allclose(mixed.sum(axis=1), 1.0, atol=1e-9)
    # A higher temperature flattens the distribution: lower maximum probability on average.
    assert hot.max(axis=1).mean() < plain.max(axis=1).mean()
    with pytest.raises(ValueError):
        TierPolicyAgent(weights, temperature=0)
    with pytest.raises(ValueError):
        TierPolicyAgent(weights, persona_weight=0.5)
    bids = TierPolicyAgent(weights, 2.0, persona, 0.3, seed=4).choose_batch(observations, mask, state, None)
    assert np.all(mask[np.arange(mask.shape[0]), bids - 1] > 0)


def test_model_from_weights_rebuilds_the_network():
    torch.manual_seed(1)
    for architecture in ("tanh", "relu-layernorm"):
        model = ActorCritic(16, 60, architecture, 3).eval()
        rebuilt = model_from_weights(decode_gmlp(encode_gmlp(model)))
        sample = torch.rand(7, 60)
        with torch.no_grad():
            for left, right in zip(model(sample), rebuilt(sample)):
                torch.testing.assert_close(left, right, rtol=0, atol=0)


def test_export_tiers_writes_files_that_load_back_as_the_same_engines(tmp_path):
    persona = {"noise": 3.0, "carryWeight": 0.5, "waste": 0.3, "wasteCards": 3}
    config = {
        "tiers": {
            "beginner": {"engine": "persona", "persona": persona},
            "casual": {"engine": "policy", "checkpoint": str(RELEASES / "ppo-deck13-u2000.pt"), "temperature": 1.5, "persona": persona, "personaWeight": 0.3},
            "skilled": {"engine": "policy", "checkpoint": str(RELEASES / "ppo-deck13-u350.pt"), "temperature": 1.0},
            "expert": {"engine": "exploit", "checkpoint": str(RELEASES / "value-deck13-i120.pt"), "exploitation": 0.5, "safety": 0.05, "endgameCards": 5},
        }
    }
    (tmp_path / "tiers.json").write_text(json.dumps(config))
    manifest = json.loads(export_tiers(tmp_path / "tiers.json", tmp_path / "out").read_text(encoding="utf-8"))
    assert [entry["engine"] for entry in manifest["models"]] == ["persona", "policy", "policy", "exploit"]
    agents = parse_agent_spec(f"release:{tmp_path / 'out'}", torch.device("cpu"))
    beginner, casual, skilled, expert = agents
    assert isinstance(beginner, PersonaAgent) and beginner.persona == Persona(3.0, 0.5, 0.3, 3)
    assert isinstance(casual, TierPolicyAgent) and (casual.temperature, casual.persona_weight) == (1.5, 0.3)
    assert isinstance(skilled, TierPolicyAgent) and (skilled.temperature, skilled.persona_weight) == (1.0, 0.0)
    assert isinstance(expert, ExploitingSearchAgent)
    assert (expert.exploitation, expert.safety, expert.endgame_cards, len(expert.opponent_model.hypotheses)) == (0.5, 0.05, 5, 92)
    header = decode_gmlp((tmp_path / "out" / "expert-v2.gmlp").read_bytes()).header["search"]
    assert np.asarray(header["openingMatrices"]).shape == (13, 13, 13)
    # The shipped opening strategies solve the shipped opening matrices.
    from training.gops_rl.solver import solve_matrix_game

    for matrix, opening in zip(header["openingMatrices"], header["openings"]):
        np.testing.assert_allclose(solve_matrix_game(np.asarray(matrix))[1], opening, atol=1e-12)
    # The policy file plays as its source checkpoint does.
    environment = _positions(8)
    reference = TierPolicyAgent.from_checkpoint(RELEASES / "ppo-deck13-u350.pt")
    observations = environment.observe(0, 2)
    np.testing.assert_allclose(
        skilled.action_probabilities(observations, environment.legal_mask(0), environment.view(), None),
        reference.action_probabilities(observations, environment.legal_mask(0), environment.view(), None),
        atol=1e-12,
    )


def test_tier_spec_loads_a_single_file():
    entry = json.loads((TIER_MODELS / "manifest.json").read_text(encoding="utf-8"))["models"][0]
    (agent,) = parse_agent_spec(f"tier:{TIER_MODELS / entry['file']}", torch.device("cpu"))
    assert isinstance(agent, PersonaAgent)


@pytest.mark.skipif(not (TIER_MODELS / "manifest.json").exists(), reason="tier models not present")
def test_tier_fixture_is_up_to_date():
    # Regenerate with `python -m training.gops_rl write-fixtures` after re-exporting the tiers.
    expected = json.loads(TIER_FIXTURE.read_text(encoding="utf-8"))
    fresh = tier_fixture()
    assert expected["files"] == fresh["files"]
    for old, new in zip(expected["positions"], fresh["positions"], strict=True):
        assert old["cards"] == new["cards"]
        for tier in ("beginner", "casual", "skilled"):
            np.testing.assert_allclose(old[tier], new[tier], atol=1e-9)
    for old_game, new_game in zip(expected["expert"], fresh["expert"], strict=True):
        for old, new in zip(old_game["rounds"], new_game["rounds"], strict=True):
            assert (old["bid"], old["rivalBid"]) == (new["bid"], new["rivalBid"])
            np.testing.assert_allclose(old["strategy"], new["strategy"], atol=1e-6)
            assert abs(old["budget"] - new["budget"]) < 1e-6


def test_load_tier_matches_the_league_agents_it_replaces():
    """The shipped Expert file plays like ``exploit:`` on the checkpoint (same settings)."""
    manifest = json.loads((TIER_MODELS / "manifest.json").read_text(encoding="utf-8"))
    entry = next(entry for entry in manifest["models"] if entry["difficulty"] == "expert")
    shipped = load_tier(TIER_MODELS / entry["file"])
    settings = entry["settings"]
    reference = ExploitingSearchAgent.from_checkpoint(
        RELEASES / "value-deck13-i120.pt", torch.device("cpu"), exploitation=settings["exploitation"], safety=settings["safety"]
    )
    environment = _positions(6, seed=9)
    observations = environment.observe(0, 2)
    # Both start from the prior here (the position is not round 1, so this is a fresh match for both).
    left = shipped.solve(observations, environment.legal_mask(0), environment.view(), np.zeros(6, dtype=np.int64))
    right = reference.solve(observations, environment.legal_mask(0), environment.view(), np.zeros(6, dtype=np.int64))
    np.testing.assert_allclose(left[0], right[0], atol=1e-6)
    np.testing.assert_allclose(left[1], right[1], atol=1e-6)


def test_shipped_tier_files_match_their_manifest_hashes_byte_for_byte():
    # The browser checks each file's SHA-256, so text files must not pick up Windows line endings.
    from training.gops_rl.export import _sha256

    manifest = json.loads((TIER_MODELS / "manifest.json").read_text(encoding="utf-8"))
    for entry in manifest["models"]:
        path = TIER_MODELS / entry["file"]
        assert _sha256(path) == entry["sha256"]
        if path.suffix == ".json":
            assert b"\r" not in path.read_bytes()
