"""Can Echo be taught a habit and then punished for it? (plan 6.11)

Echo (``adaptive.py``) starts every match from a model of the player learned from their earlier
matches. A player could exploit that across matches: play a habit until Echo expects it, then
punish the strategy Echo uses against the habit. The per-match risk budget is meant to stop this.
The Expert's budget bounds what a flawless opponent takes in one match, and Echo keeps it, but
that is an argument, not a measurement. This module measures it in three steps:

1. ``teach``: a teacher (a fixed habit) plays a run of matches against Echo, which learns after
   each one, as in the app. The history is saved for step 2.
2. The best-response probe (``probe --agent echo:<history.json> --save-learners``) trains a fresh
   PPO agent against Echo frozen after that history: the strongest punisher of that model we have.
3. ``echo_runs``: many runs of "teach for T matches, then punish for P matches" against Echo, which
   keeps learning throughout (also from the punisher's bids), and against the Expert on the same
   deals with the same players. The punishing matches' score is the number to compare with the
   Expert's own probe score.
"""

from __future__ import annotations

import json
import multiprocessing
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Sequence

import numpy as np

from .adaptive import DEFAULT_ECHO_MODEL, AdaptiveSearchAgent, MatchRecord, load_echo, write_history
from .agents import reseed
from .arena import bootstrap_interval_from_counts
from .vector_env import VectorGOPSEnvironment

# The adversary sits in seat 0 (the app's player), Echo in seat 1.
ADVERSARY, ECHO = 0, 1


def _deal_seeds(seed: int, match: int, runs: Sequence[int]) -> np.ndarray:
    return np.asarray([(seed * 1_000_003 + run * 7919 + match * 104_729) % 2**32 for run in runs], dtype=np.uint64)


def play_match(echo: AdaptiveSearchAgent, adversary, seeds: np.ndarray) -> tuple[list[MatchRecord], np.ndarray]:
    """One match per seed between the adversary (seat 0) and Echo (seat 1), with whatever Echo has learned.

    Returns the records (bids as adversary, Echo) and the adversary's margins.
    """
    environment = VectorGOPSEnvironment(13)
    state = environment.reset(seeds)
    games = len(seeds)
    version = getattr(adversary, "observation_version", 1)
    for _ in range(13):
        bids = adversary.choose_batch(environment.observe(ADVERSARY, version), environment.legal_mask(ADVERSARY), state, np.zeros(games, dtype=np.int64))
        answers = echo.choose_batch(environment.observe(ECHO, echo.observation_version), environment.legal_mask(ECHO), state, np.ones(games, dtype=np.int64))
        state = environment.step(bids, answers)
    records = [
        MatchRecord(tuple(int(p) for p in environment.prize_order[game]), tuple((int(a), int(b)) for a, b in environment.bids[game]))
        for game in range(games)
    ]
    return records, (environment.scores[:, ADVERSARY] - environment.scores[:, ECHO]).astype(np.int64)


def play_runs(
    echo: AdaptiveSearchAgent,
    schedule: Sequence,
    runs: Sequence[int],
    seed: int,
    learn: bool = True,
) -> tuple[np.ndarray, list[list[MatchRecord]]]:
    """Runs of ``len(schedule)`` matches: match m is against ``schedule[m]``, on deals fixed by (seed, run, m).

    With ``learn`` Echo studies each run's earlier matches before every match, as in the app;
    without it Echo has nothing to learn from and plays exactly as the Expert. Returns the
    adversary's margins, (runs, matches), and each run's history (newest first).
    """
    histories: list[list[MatchRecord]] = [[] for _ in runs]
    margins = np.zeros((len(runs), len(schedule)), dtype=np.int64)
    for match, adversary in enumerate(schedule):
        echo.learn_each(histories if learn else [[] for _ in runs])
        reseed(echo, seed * 31 + match)
        reseed(adversary, seed * 37 + match)
        records, margins[:, match] = play_match(echo, adversary, _deal_seeds(seed, match, runs))
        for history, record in zip(histories, records):
            history.insert(0, record)
    return margins, histories


def teach(teacher, matches: int, seed: int, model: Path = DEFAULT_ECHO_MODEL) -> tuple[list[MatchRecord], np.ndarray]:
    """One run of ``teacher`` against a learning Echo; returns its history (newest first) and margins."""
    echo = load_echo(model, seed)
    margins, histories = play_runs(echo, [teacher] * matches, [0], seed)
    return histories[0], margins[0]


def _run_chunk(task: tuple) -> dict:
    """A worker: play some runs against Echo and against the Expert. Builds its own agents."""
    import torch

    from .league_eval import parse_agent_spec

    torch.set_num_threads(1)
    model, teacher_spec, punisher_spec, teach_matches, punish_matches, runs, seed = task
    echo = load_echo(Path(model), seed)
    teacher = parse_agent_spec(teacher_spec, torch.device("cpu"), seed)[0]
    punisher = parse_agent_spec(punisher_spec, torch.device("cpu"), seed)[0]
    schedule = [teacher] * teach_matches + [punisher] * punish_matches
    echo_margins, _ = play_runs(echo, schedule, runs, seed, learn=True)
    expert_margins, _ = play_runs(echo, schedule, runs, seed, learn=False)
    return {"runs": list(runs), "echo": echo_margins.tolist(), "expert": expert_margins.tolist()}


def _scores(margins: np.ndarray) -> np.ndarray:
    return np.where(margins > 0, 1.0, np.where(margins == 0, 0.5, 0.0))


def _summary(margins: np.ndarray, seed: int) -> dict:
    scores = _scores(margins)
    wins, losses = int(np.sum(margins > 0)), int(np.sum(margins < 0))
    draws = int(margins.size - wins - losses)
    low, high = bootstrap_interval_from_counts(wins, losses, draws, seed) if margins.size else (float("nan"), float("nan"))
    return {
        "games": int(margins.size),
        "score": round(float(scores.mean()), 4) if margins.size else None,
        "score95CI": [round(low, 4), round(high, 4)],
        "meanMargin": round(float(margins.mean()), 2) if margins.size else None,
    }


def echo_runs(
    teacher: str,
    punisher: str,
    teach_matches: int,
    punish_matches: int,
    runs: int,
    seed: int,
    workers: int = 1,
    model: Path = DEFAULT_ECHO_MODEL,
    progress=None,
) -> dict:
    """``runs`` runs of ``teach_matches`` against ``teacher``, then ``punish_matches`` against ``punisher``
    (agent specs), against Echo and against the Expert on the same deals. Scores are the adversary's."""
    started = time.perf_counter()
    chunks = [list(chunk) for chunk in np.array_split(np.arange(runs), max(1, workers)) if chunk.size]
    tasks = [(str(model), teacher, punisher, teach_matches, punish_matches, chunk, seed) for chunk in chunks]
    if len(tasks) == 1:
        parts = [_run_chunk(tasks[0])]
    else:
        with multiprocessing.get_context("spawn").Pool(len(tasks)) as pool:
            parts = pool.map(_run_chunk, tasks)
    echo = np.concatenate([np.asarray(part["echo"], dtype=np.int64).reshape(len(part["runs"]), -1) for part in parts])
    expert = np.concatenate([np.asarray(part["expert"], dtype=np.int64).reshape(len(part["runs"]), -1) for part in parts])
    total = teach_matches + punish_matches
    per_match = [
        {
            "match": match + 1,
            "phase": "teach" if match < teach_matches else "punish",
            "echo": _summary(echo[:, match], seed),
            "expert": _summary(expert[:, match], seed),
        }
        for match in range(total)
    ]
    punish = slice(teach_matches, total)
    report = {
        "schemaVersion": 1,
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "model": Path(model).as_posix(),
        "teacher": teacher,
        "punisher": punisher,
        "teachMatches": teach_matches,
        "punishMatches": punish_matches,
        "runs": runs,
        "seed": seed,
        "punishing": {"echo": _summary(echo[:, punish], seed), "expert": _summary(expert[:, punish], seed)},
        "teaching": {"echo": _summary(echo[:, :teach_matches], seed), "expert": _summary(expert[:, :teach_matches], seed)},
        "wholeRun": {"echo": _summary(echo, seed), "expert": _summary(expert, seed)},
        "perMatch": per_match,
        "seconds": round(time.perf_counter() - started, 1),
    }
    if progress:
        progress(f"{teacher} then {punisher}: punishing score vs Echo {report['punishing']['echo']['score']}, vs Expert {report['punishing']['expert']['score']}")
    return report


def render_runs_markdown(report: dict) -> str:
    def cell(summary: dict) -> str:
        low, high = summary["score95CI"]
        return f"{summary['score']:.3f} ({low:.3f}–{high:.3f}) | {summary['meanMargin']:+.1f}"

    lines = [
        f"# Echo runs: {report['teacher']} for {report['teachMatches']} matches, then {report['punisher']} for {report['punishMatches']}",
        "",
        f"- Created: {report['createdAt']}; {report['runs']} runs, seed {report['seed']}, {report['seconds']:.0f} s",
        f"- Echo and the Expert (`{report['model']}`) play the same deals against the same players. Scores are the adversary's (win 1, draw ½).",
        "- Echo learns from every earlier match of its run, the punishing ones included; the Expert learns nothing across matches.",
        "",
        "| Matches | vs Echo: score (95% CI) | margin | vs Expert: score (95% CI) | margin |",
        "|---|---|---:|---|---:|",
    ]
    for label, key in (("Teaching", "teaching"), ("**Punishing**", "punishing"), ("Whole run", "wholeRun")):
        lines.append(f"| {label} | {cell(report[key]['echo'])} | {cell(report[key]['expert'])} |")
    lines += ["", "| Match | Phase | vs Echo | margin | vs Expert | margin |", "|---:|---|---|---:|---|---:|"]
    for row in report["perMatch"]:
        lines.append(f"| {row['match']} | {row['phase']} | {cell(row['echo'])} | {cell(row['expert'])} |")
    return "\n".join(lines) + "\n"


def write_runs_report(report: dict, output: Path) -> Path:
    output.mkdir(parents=True, exist_ok=True)
    (output / "runs.json").write_bytes((json.dumps(report, indent=1) + "\n").encode("utf-8"))
    markdown = output / "runs.md"
    markdown.write_bytes(render_runs_markdown(report).encode("utf-8"))
    return markdown


def write_teaching(output: Path, teacher: str, matches: int, seed: int, model: Path = DEFAULT_ECHO_MODEL) -> Path:
    """Teach Echo with ``teacher`` (an agent spec) and save the history for ``echo:<history.json>``."""
    import torch

    from .league_eval import parse_agent_spec

    agent = parse_agent_spec(teacher, torch.device("cpu"), seed)[0]
    history, margins = teach(agent, matches, seed, model)
    path = Path(output) / "history.json"
    write_history(path, model, history, teacher=teacher, seed=seed, teacherMargins=margins.tolist())
    return path
