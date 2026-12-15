import json
from pathlib import Path

import pytest

from training.gops_rl.probe import ProbeSettings
from training.gops_rl.release import ReleaseGates, evaluate_gates, install, run_release, score_to_elo

TIERS = ("beginner", "casual", "skilled", "expert")


def _league(head_to_head: list[float], noisy: list[float]) -> dict:
    """A league report with the three adjacent head-to-head scores (casual over beginner, ...) and the noisy-match scores."""
    matrix = {tier: {} for tier in TIERS}
    for (lower, upper), score in zip(zip(TIERS, TIERS[1:]), head_to_head):
        matrix[upper][lower] = {"scoreRate": score, "wins": 1, "losses": 1, "draws": 0}
    for tier, score in zip(TIERS, noisy):
        matrix[tier]["noisy-match"] = {"scoreRate": score, "wins": 1, "losses": 1, "draws": 0}
    return {"matrix": matrix}


PROBE = {"scoreRate": 0.472, "scoreRate95CI": [0.458, 0.489], "bestUpdate": 150}


def test_score_to_elo_matches_the_elo_scale():
    assert score_to_elo(0.5) == pytest.approx(0.0)
    assert score_to_elo(0.703) == pytest.approx(150.0, abs=0.5)
    assert score_to_elo(1.0) > 2000  # clipped, finite


def test_the_shipped_2_3_league_passes_the_league_gates():
    report = json.loads((Path(__file__).parents[2] / "training/reports/league-tiers-v2/league.json").read_text(encoding="utf-8"))
    results = evaluate_gates(report, PROBE, ReleaseGates())
    assert [result["passed"] for result in results] == [True] * 5


def test_each_gate_can_refuse_on_its_own():
    good = _league([0.75, 0.75, 0.75], [0.1, 0.3, 0.6, 0.76])
    assert all(result["passed"] for result in evaluate_gates(good, PROBE, ReleaseGates()))

    weak_step = evaluate_gates(_league([0.75, 0.69, 0.75], [0.1, 0.3, 0.6, 0.76]), PROBE, ReleaseGates())
    assert [result["passed"] for result in weak_step] == [True, False, True, True, True]
    assert weak_step[1]["gate"] == "skilled beats casual" and weak_step[1]["value"] < 150

    flat_noisy = evaluate_gates(_league([0.75, 0.75, 0.75], [0.1, 0.3, 0.3, 0.76]), PROBE, ReleaseGates())
    assert [result["passed"] for result in flat_noisy] == [True, True, True, False, True]

    exploitable = evaluate_gates(good, {**PROBE, "scoreRate": 0.56}, ReleaseGates())
    assert [result["passed"] for result in exploitable] == [True, True, True, True, False]
    assert evaluate_gates(good, {**PROBE, "scoreRate": 0.56}, ReleaseGates(max_probe_score=0.6))[-1]["passed"]


def test_a_missing_probe_fails_its_gate():
    results = evaluate_gates(_league([0.75] * 3, [0.1, 0.3, 0.6, 0.76]), None, ReleaseGates())
    assert [result["passed"] for result in results] == [True, True, True, True, False]


def _persona(noise: float, waste: float = 0.0) -> dict:
    return {"engine": "persona", "persona": {"noise": noise, "carryWeight": 0.5, "waste": waste, "wasteCards": 3}}


def _config(tmp_path, noises: tuple[float, ...]) -> Path:
    path = tmp_path / "tiers.json"
    path.write_text(json.dumps({"tiers": {tier: _persona(noise) for tier, noise in zip(TIERS, noises)}}), encoding="utf-8")
    return path


SMALL_PROBE = ProbeSettings(updates=2, games_per_update=32, checks=1, check_games=20, evaluation_games=40)


def test_release_refuses_a_tier_set_that_fails_a_gate_and_leaves_the_models_alone(tmp_path):
    output = tmp_path / "models"
    output.mkdir()
    (output / "manifest.json").write_text('{"models": []}', encoding="utf-8")
    config = _config(tmp_path, (3.0, 3.0, 3.0, 3.0))  # four identical tiers: no gap between any two
    result = run_release(
        config, "test", output, tmp_path / "report", games=200, workers=1, probe_settings=SMALL_PROBE, progress=lambda line: None
    )
    assert not result["passed"] and not result["installed"]
    assert [gate["passed"] for gate in result["gates"][:3]] == [False, False, False]
    assert "not run" in result["gates"][-1]["detail"]
    assert sorted(path.name for path in output.iterdir()) == ["manifest.json"]
    assert (output / "manifest.json").read_text(encoding="utf-8") == '{"models": []}'
    report = (tmp_path / "report" / "release.md").read_text(encoding="utf-8")
    assert "**Refused.**" in report and "FAIL" in report
    assert (tmp_path / "report" / "candidate" / "manifest.json").exists()


def test_release_installs_when_every_gate_passes_and_reuses_the_league(tmp_path):
    output = tmp_path / "models"
    output.mkdir()
    (output / "old-v1.gmlp").write_bytes(b"old")
    (output / "manifest.json").write_text(json.dumps({"models": [{"file": "old-v1.gmlp"}]}), encoding="utf-8")
    config = _config(tmp_path, (9.0, 5.0, 2.5, 0.5))
    # Loose gates: this checks the plumbing, not the strength of four personas.
    gates = ReleaseGates(min_adjacent_elo=-1000.0, max_probe_score=1.0)
    messages: list[str] = []
    result = run_release(config, "test", output, tmp_path / "report", games=300, probe_settings=SMALL_PROBE, gates=gates, progress=messages.append)
    if not result["passed"]:  # the personas' noisy-match scores must rise for this to be a fair test
        pytest.fail(json.dumps(result["gates"], indent=1))
    assert result["installed"]
    manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
    assert [entry["difficulty"] for entry in manifest["models"]] == list(TIERS)
    assert manifest["release"]["name"] == "test" and all(gate["passed"] for gate in manifest["release"]["gates"])
    for entry in manifest["models"]:
        assert (output / entry["file"]).exists()
    assert not (output / "old-v1.gmlp").exists()
    assert not (tmp_path / "report" / "candidate").exists()
    assert json.loads((tmp_path / "report" / "manifest.json").read_text(encoding="utf-8")) == manifest

    again = run_release(config, "test", output, tmp_path / "report", games=300, probe_settings=SMALL_PROBE, gates=gates, progress=messages.append)
    assert again["passed"]
    assert sum("reusing it" in message for message in messages) == 2  # league and probe


def test_dry_run_and_skip_probe_install_nothing(tmp_path):
    config = _config(tmp_path, (9.0, 5.0, 2.5, 0.5))
    gates = ReleaseGates(min_adjacent_elo=-1000.0, max_probe_score=1.0)
    dry = run_release(
        config, "test", tmp_path / "dry", tmp_path / "report-dry", games=300, probe_settings=SMALL_PROBE, gates=gates, dry_run=True, progress=lambda line: None
    )
    assert dry["passed"] and not dry["installed"] and not (tmp_path / "dry").exists()
    skipped = run_release(
        config, "test", tmp_path / "skip", tmp_path / "report-skip", games=300, gates=gates, skip_probe=True, progress=lambda line: None
    )
    assert not skipped["passed"] and not skipped["installed"] and "skipped" in skipped["gates"][-1]["detail"]
    assert not (tmp_path / "skip").exists()


def test_install_removes_only_files_the_old_manifest_listed(tmp_path):
    candidate, output = tmp_path / "candidate", tmp_path / "models"
    candidate.mkdir()
    output.mkdir()
    (candidate / "a-v2.json").write_bytes(b"new")
    (output / "a-v1.json").write_bytes(b"old")
    (output / "unrelated.txt").write_bytes(b"keep")
    (output / "manifest.json").write_text(json.dumps({"models": [{"file": "a-v1.json"}]}), encoding="utf-8")
    install(candidate, {"models": [{"file": "a-v2.json"}]}, output)
    assert sorted(path.name for path in output.iterdir()) == ["a-v2.json", "manifest.json", "unrelated.txt"]
