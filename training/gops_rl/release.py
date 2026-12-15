"""Release pipeline for the browser tiers (plan 1.7).

``release`` takes a tier config (the file ``export-tiers`` reads), builds the four tier files in a
staging directory, plays them in a league against each other and the heuristics, runs the gates,
and only installs the files and the manifest into the web models directory if every gate passes.

Gates (``ReleaseGates``):

1. Each tier beats the one below it head to head by at least ``min_adjacent_elo`` (the Elo that
   the head-to-head score rate implies: 400·log10(s / (1 − s))).
2. The score against ``noisy-match``, the human proxy, rises with every tier.
3. The best-response probe of the top tier scores at most ``max_probe_score``.

The probe takes about an hour for the Expert, so it runs last, and not at all when an earlier gate
already refused the release. The league and the probe are cached in the report directory under a
fingerprint of the tier files and settings, so a rerun that changes nothing costs nothing.
"""

from __future__ import annotations

import hashlib
import json
import math
import shutil
import time
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

import torch

from .agents import HEURISTICS
from .league_eval import parse_agent_spec, run_league
from .parallel import ParallelAgent, default_workers, parallel_if_worthwhile
from .probe import ProbeSettings, probe_report, render_probe_markdown
from .tiers import TIER_ORDER, export_tiers, load_tier

HUMAN_PROXY = "noisy-match"


@dataclass(frozen=True)
class ReleaseGates:
    min_adjacent_elo: float = 150.0
    max_probe_score: float = 0.55


def score_to_elo(score: float) -> float:
    """The Elo difference that a head-to-head score rate implies."""
    score = min(max(score, 1e-6), 1 - 1e-6)
    return 400.0 * math.log10(score / (1.0 - score))


# --------------------------------------------------------------------------- gates


def evaluate_gates(league: dict, probe: dict | None, gates: ReleaseGates, tiers: tuple[str, ...] = TIER_ORDER) -> list[dict]:
    """The gate results for a league report (names = tier names) and the top tier's probe row.

    ``probe`` is None when the probe wasn't run; that fails its gate, because an unprobed release
    isn't verified.
    """
    matrix = league["matrix"]
    results = []
    for lower, upper in zip(tiers, tiers[1:]):
        record = matrix[upper][lower]
        elo = score_to_elo(record["scoreRate"])
        results.append(
            {
                "gate": f"{upper} beats {lower}",
                "passed": elo >= gates.min_adjacent_elo,
                "value": round(elo, 1),
                "threshold": f"≥ {gates.min_adjacent_elo:g} Elo",
                "detail": f"{record['scoreRate']:.3f} head to head ({record['wins']}-{record['losses']}-{record['draws']})",
            }
        )
    scores = [matrix[tier][HUMAN_PROXY]["scoreRate"] for tier in tiers]
    rising = all(later > earlier for earlier, later in zip(scores, scores[1:]))
    results.append(
        {
            "gate": f"score vs {HUMAN_PROXY} rises",
            "passed": rising,
            "value": [round(score, 3) for score in scores],
            "threshold": "strictly rising by tier",
            "detail": " < ".join(f"{tier} {score:.3f}" for tier, score in zip(tiers, scores)),
        }
    )
    top = tiers[-1]
    if probe is None:
        results.append(
            {"gate": f"probe of {top}", "passed": False, "value": None, "threshold": f"≤ {gates.max_probe_score:g}", "detail": "not run"}
        )
    else:
        low, high = probe["scoreRate95CI"]
        results.append(
            {
                "gate": f"probe of {top}",
                "passed": probe["scoreRate"] <= gates.max_probe_score,
                "value": probe["scoreRate"],
                "threshold": f"≤ {gates.max_probe_score:g}",
                "detail": f"95% CI {low:.3f} … {high:.3f}, best update {probe['bestUpdate']}",
            }
        )
    return results


# --------------------------------------------------------------------------- stages


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _fingerprint(*parts) -> str:
    return hashlib.sha256(json.dumps(parts, sort_keys=True, default=str).encode("utf-8")).hexdigest()


def _cached(directory: Path, fingerprint: str, name: str) -> dict | None:
    stamp, file = directory / "fingerprint.txt", directory / name
    if stamp.exists() and file.exists() and stamp.read_text(encoding="utf-8").strip() == fingerprint:
        return json.loads(file.read_text(encoding="utf-8"))
    return None


def _stamp(directory: Path, fingerprint: str) -> None:
    (directory / "fingerprint.txt").write_text(fingerprint + "\n", encoding="utf-8")


def _run_league_stage(entries: list[dict], candidate: Path, directory: Path, games: int, seed: int, workers: int, progress) -> dict:
    fingerprint = _fingerprint([entry["sha256"] for entry in entries], games, seed, sorted(HEURISTICS))
    cached = _cached(directory, fingerprint, "league.json")
    if cached is not None:
        progress("League: unchanged since the last run, reusing it")
        return cached
    agents = [load_tier(candidate / entry["file"], seed + index, entry["difficulty"]) for index, entry in enumerate(entries, start=1)]
    device = torch.device("cpu")
    for name in HEURISTICS:
        agents += parse_agent_spec(name, device, seed)
    progress(f"League: {len(agents)} agents, {games} games per seat per pair")
    directory.mkdir(parents=True, exist_ok=True)
    run_league(agents, games, seed, directory, 13, 200, progress=progress, workers=workers)
    _stamp(directory, fingerprint)
    return json.loads((directory / "league.json").read_text(encoding="utf-8"))


def _run_probe_stage(entry: dict, candidate: Path, directory: Path, settings: ProbeSettings, workers: int, progress) -> dict:
    fingerprint = _fingerprint(entry["sha256"], asdict(settings))
    cached = _cached(directory, fingerprint, "probe.json")
    if cached is not None:
        progress("Probe: unchanged since the last run, reusing it")
        return cached["agents"][0]
    spec = f"{entry['difficulty']}=tier:{(candidate / entry['file']).as_posix()}"
    built = parse_agent_spec(spec, torch.device("cpu"), settings.seed + 1)
    agents = [parallel_if_worthwhile(agent, spec, workers, settings.seed + 1, position, "cpu") for position, agent in enumerate(built)]
    try:
        report = probe_report(agents, settings, torch.device("cpu"), False, progress=progress)
    finally:
        for agent in agents:
            if isinstance(agent, ParallelAgent):
                agent.close()
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "probe.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    (directory / "probe.md").write_text(render_probe_markdown(report), encoding="utf-8")
    _stamp(directory, fingerprint)
    return report["agents"][0]


def install(candidate: Path, manifest: dict, output: Path) -> None:
    """Copy the staged tier files and the manifest into ``output``, then drop files the previous manifest listed."""
    output.mkdir(parents=True, exist_ok=True)
    previous = output / "manifest.json"
    stale: set[str] = set()
    if previous.exists():
        try:
            stale = {entry["file"] for entry in json.loads(previous.read_text(encoding="utf-8"))["models"]}
        except (ValueError, KeyError, TypeError):
            stale = set()
    current = {entry["file"] for entry in manifest["models"]}
    for name in sorted(current):
        shutil.copyfile(candidate / name, output / name)
    for name in sorted(stale - current):
        (output / name).unlink(missing_ok=True)
    previous.write_bytes((json.dumps(manifest, indent=2) + "\n").encode("utf-8"))


# --------------------------------------------------------------------------- the release


def run_release(
    config: Path,
    name: str,
    output: Path,
    report_dir: Path,
    games: int = 3000,
    seed: int = 9182,
    workers: int = 1,
    probe_workers: int | None = None,
    probe_settings: ProbeSettings | None = None,
    gates: ReleaseGates = ReleaseGates(),
    skip_probe: bool = False,
    dry_run: bool = False,
    progress: Callable[[str], None] = print,
) -> dict:
    """Stage, rate and gate the tiers of ``config``; install them into ``output`` only if every gate passes.

    Returns the result dict that is also written to ``release.json``: ``passed``, ``installed``, the gate
    results and the tiers. ``output`` is untouched unless ``passed`` and not ``dry_run``.
    """
    started = time.perf_counter()
    probe_settings = probe_settings or ProbeSettings(seed=seed)
    probe_workers = default_workers() if probe_workers is None else probe_workers
    report_dir.mkdir(parents=True, exist_ok=True)
    candidate = report_dir / "candidate"
    shutil.rmtree(candidate, ignore_errors=True)
    export_tiers(config, candidate)
    manifest = json.loads((candidate / "manifest.json").read_text(encoding="utf-8"))
    entries = sorted(manifest["models"], key=lambda entry: TIER_ORDER.index(entry["difficulty"]))
    progress(f"Staged {len(entries)} tiers from {config.as_posix()} in {candidate.as_posix()}")

    league = _run_league_stage(entries, candidate, report_dir / "league", games, seed, workers, progress)
    results = evaluate_gates(league, None, gates)
    league_passed = all(result["passed"] for result in results[:-1])
    probe_row = None
    if not league_passed:
        results[-1]["detail"] = "not run: an earlier gate already refused the release"
    elif skip_probe:
        results[-1]["detail"] = "skipped (--skip-probe); a release needs it"
    else:
        probe_row = _run_probe_stage(entries[-1], candidate, report_dir / "probe", probe_settings, probe_workers, progress)
        results = evaluate_gates(league, probe_row, gates)
    passed = all(result["passed"] for result in results)

    installed = False
    manifest["release"] = {
        "name": name,
        "report": report_dir.as_posix(),
        "gates": [{"gate": result["gate"], "passed": result["passed"]} for result in results],
    }
    if passed and not dry_run:
        install(candidate, manifest, output)
        installed = True
        shutil.rmtree(candidate)
        (report_dir / "manifest.json").write_bytes((json.dumps(manifest, indent=2) + "\n").encode("utf-8"))

    result = {
        "schemaVersion": 1,
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "name": name,
        "config": config.as_posix(),
        "passed": passed,
        "installed": installed,
        "dryRun": dry_run,
        "output": output.as_posix(),
        "gates": results,
        "gateSettings": asdict(gates),
        "leagueGamesPerSeat": games,
        "seed": seed,
        "probeSettings": asdict(probe_settings),
        "tiers": [
            {"difficulty": entry["difficulty"], "engine": entry["engine"], "file": entry["file"], "sha256": entry["sha256"], "settings": entry["settings"]}
            for entry in entries
        ],
        "seconds": round(time.perf_counter() - started, 1),
    }
    (report_dir / "release.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    (report_dir / "release.md").write_text(render_release_markdown(result, league), encoding="utf-8")
    return result


def render_release_markdown(result: dict, league: dict) -> str:
    if result["installed"]:
        verdict = f"**Released.** The tiers were installed in `{result['output']}`."
    elif result["passed"]:
        verdict = f"**All gates passed,** but this was a dry run, so nothing was installed in `{result['output']}`."
    else:
        verdict = f"**Refused.** At least one gate failed, so `{result['output']}` was not changed."
    lines = [
        f"# Release {result['name']}",
        "",
        f"- Created: {result['createdAt']} · config `{result['config']}` · {result['seconds']:.0f} s",
        f"- League: {result['leagueGamesPerSeat']} games per seat per pair, seed {result['seed']} (details in `league/`)",
        "",
        verdict,
        "",
        "## Gates",
        "",
        "| Gate | Result | Value | Needs | Detail |",
        "|---|---|---|---|---|",
    ]
    for gate in result["gates"]:
        value = gate["value"] if gate["value"] is not None else "—"
        lines.append(f"| {gate['gate']} | {'pass' if gate['passed'] else '**FAIL**'} | {value} | {gate['threshold']} | {gate['detail']} |")
    lines += ["", "## Tiers", "", "| Tier | Engine | File | SHA-256 |", "|---|---|---|---|"]
    for tier in result["tiers"]:
        lines.append(f"| {tier['difficulty']} | {tier['engine']} | `{tier['file']}` | `{tier['sha256'][:12]}…` |")
    ranked = ", ".join(f"{entry['name']} {entry['elo']:+.0f}" for entry in league["ratings"])
    lines += ["", "## League ratings", "", ranked, ""]
    return "\n".join(lines)
