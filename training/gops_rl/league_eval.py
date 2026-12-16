"""Round-robin league evaluation with Bradley-Terry Elo ratings.

Every pair of agents plays the same set of deals from both seats, so seat and deal
luck cancel out. Ratings are fitted with the Bradley-Terry model, with draws counted
as half a win, and are reported on the Elo scale (400 points = 10:1 odds), anchored
so the ``random`` agent sits at 0 when it is present.
"""

from __future__ import annotations

import json
import math
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Sequence

import numpy as np
import torch

from .agents import HEURISTICS, Agent, MlpFilePolicyAgent, OnnxPolicyAgent, PolicyAgent, release_agents, reseed
from .arena import play_matchup

ELO_PER_NAT = 400.0 / math.log(10.0)


@dataclass(frozen=True)
class PairRecord:
    """Aggregated results of ``row`` against ``column`` over both seats, from the row's side."""

    row: int
    column: int
    wins: int
    losses: int
    draws: int
    mean_margin: float

    @property
    def games(self) -> int:
        return self.wins + self.losses + self.draws

    @property
    def score_rate(self) -> float:
        return (self.wins + 0.5 * self.draws) / self.games if self.games else 0.5


# --------------------------------------------------------------------------- agent specs


def parse_agent_spec(spec: str, device: torch.device, seed: int = 0) -> list[Agent]:
    """Build agents from ``[label=]kind[:argument][@temperature]``.

    Kinds: any heuristic name (``random``, ``match-prize``, ...), ``ckpt:<path.pt>``,
    ``onnx:<path.onnx>``, ``mlp:<path.gmlp>``, ``search:<path.pt>`` (depth-1 matrix-game search over the checkpoint's
    value head), ``search-endgame:<path.pt>`` (the same, with the last 5 rounds solved exactly, as the browser
    plays it), ``exploit:<path.pt>[@p[,safety]]`` (search-endgame playing a restricted Nash response to an opponent
    model, with exploitation weight ``p`` and a risk budget ``safety``; plan 2.6), ``tier:<file>`` (a browser tier file,
    played as the browser plays it; plan 2.3), ``echo:<history.json>`` (Echo, the adaptive Expert, after the player
    history in the file and frozen there; plan 6.11), or ``release:<models dir>`` (expands to every tier in the manifest).
    """
    label: str | None = None
    body = spec.strip()
    if "=" in body:
        label, body = body.split("=", 1)
        label = label.strip() or None
    temperature = 1.0
    if "@" in body:
        head, tail = body.rsplit("@", 1)
        try:
            temperature = float(tail)
            body = head
        except ValueError:
            pass
    kind, _, argument = body.partition(":")
    kind = kind.strip().lower()

    if kind in HEURISTICS:
        if argument:
            raise ValueError(f"Heuristic '{kind}' takes no argument: {spec}")
        agent = HEURISTICS[kind](seed)
        if label:
            agent.name = label
        return [agent]
    if not argument:
        raise ValueError(f"Agent spec '{spec}' needs a path after '{kind}:'")
    path = Path(argument)
    if kind == "ckpt":
        name = label or (path.stem if temperature == 1.0 else f"{path.stem}@{temperature:g}")
        return [PolicyAgent(path, device, seed, temperature, name)]
    if kind == "onnx":
        name = label or (path.stem if temperature == 1.0 else f"{path.stem}@{temperature:g}")
        return [OnnxPolicyAgent(path, seed, temperature, name)]
    if kind == "mlp":
        name = label or (path.stem if temperature == 1.0 else f"{path.stem}@{temperature:g}")
        return [MlpFilePolicyAgent(path, seed, temperature, name)]
    if kind in ("search", "search-endgame"):
        from .search import ENDGAME_CARDS, ValueSearchAgent  # local import: search imports solver, which imports this package's agents

        endgame = ENDGAME_CARDS if kind == "search-endgame" else 0
        return [ValueSearchAgent.from_checkpoint(path, device, seed, label or f"{kind}:{path.stem}", endgame_cards=endgame)]
    if kind == "exploit":
        from .exploit import DEFAULT_EXPLOITATION, DEFAULT_SAFETY, ExploitingSearchAgent

        # For this kind the '@' suffix is ``p`` or ``p,safety`` (``none`` for no risk limit), not a temperature.
        exploitation, safety = DEFAULT_EXPLOITATION, DEFAULT_SAFETY
        if "@" in argument:
            argument, settings = argument.rsplit("@", 1)
            path = Path(argument)
            weight, _, limit = settings.partition(",")
            exploitation = float(weight)
            if limit:
                safety = None if limit.strip().lower() == "none" else float(limit)
        elif "@" in spec:
            exploitation = temperature
        return [ExploitingSearchAgent.from_checkpoint(path, device, seed, label, exploitation=exploitation, safety=safety)]
    if kind == "tier":
        from .tiers import load_tier

        return [load_tier(path, seed, label or path.stem)]
    if kind == "echo":
        from .adaptive import echo_from_history

        return [echo_from_history(path, seed, label)]
    if kind == "release":
        agents = release_agents(path, seed, temperature)
        if temperature != 1.0:
            for agent in agents:
                agent.name = f"{agent.name}@{temperature:g}"
        if label:
            for agent in agents:
                agent.name = f"{label}-{agent.name}"
        return list(agents)
    raise ValueError(f"Unknown agent kind '{kind}' in spec '{spec}'. Heuristics: {', '.join(HEURISTICS)}")


# --------------------------------------------------------------------------- tournament


def _stream(*values: int) -> int:
    return int(np.random.SeedSequence([value & 0xFFFFFFFF for value in values]).generate_state(1)[0])


def _play_pair(agents: Sequence[Agent], row: int, column: int, games_per_seat: int, seed: int, deck_size: int, ties: str = "carry") -> PairRecord:
    """Both seats of one pair, on the pair's own deals and random streams (so any order gives the same result)."""
    deal_seed = _stream(seed, row, column)
    reseed(agents[row], _stream(seed, row, column, 0))
    reseed(agents[column], _stream(seed, row, column, 1))
    first = play_matchup(agents[row], agents[column], games_per_seat, deal_seed, deck_size, ties)
    reseed(agents[row], _stream(seed, row, column, 2))
    reseed(agents[column], _stream(seed, row, column, 3))
    second = play_matchup(agents[column], agents[row], games_per_seat, deal_seed, deck_size, ties)
    return PairRecord(
        row=row,
        column=column,
        wins=first.wins + second.losses,
        losses=first.losses + second.wins,
        draws=first.draws + second.draws,
        mean_margin=(first.mean_score_difference - second.mean_score_difference) / 2,
    )


def _play_pair_in_worker(task: tuple) -> PairRecord:
    torch.set_num_threads(1)
    return _play_pair(*task)


def round_robin(
    agents: Sequence[Agent],
    games_per_seat: int,
    seed: int,
    deck_size: int = 13,
    progress: Callable[[str], None] | None = print,
    workers: int = 1,
    ties: str = "carry",
) -> list[PairRecord]:
    """Play every unordered pair from both seats on identical deals.

    With ``workers`` > 1 the pairs run in separate processes. Every pair seeds its own deals and
    random streams, so the records are the same as a serial run.
    """
    names = [agent.name for agent in agents]
    if len(set(names)) != len(names):
        raise ValueError(f"Agent names must be unique: {names}")
    pairs = [(row, column) for row in range(len(agents)) for column in range(row + 1, len(agents))]
    started = time.perf_counter()
    records: list[PairRecord] = []

    def report(record: PairRecord) -> None:
        records.append(record)
        if progress:
            elapsed = time.perf_counter() - started
            progress(
                f"[{len(records):>3}/{len(pairs)}] {names[record.row]} vs {names[record.column]}: "
                f"{record.score_rate:.3f} ({record.mean_margin:+.1f} pts)  {elapsed:.0f}s"
            )

    if workers <= 1:
        for row, column in pairs:
            report(_play_pair(agents, row, column, games_per_seat, seed, deck_size, ties))
        return records
    from concurrent.futures import ProcessPoolExecutor, as_completed

    with ProcessPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(_play_pair_in_worker, (agents, row, column, games_per_seat, seed, deck_size, ties)) for row, column in pairs]
        for future in as_completed(futures):
            report(future.result())
    return sorted(records, key=lambda record: (record.row, record.column))


# --------------------------------------------------------------------------- ratings


def _pair_matrices(agent_count: int, records: Sequence[PairRecord], counts: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray]:
    """Return (points won by i against j, games between i and j) matrices."""
    points = np.zeros((agent_count, agent_count))
    games = np.zeros((agent_count, agent_count))
    for index, record in enumerate(records):
        wins, losses, draws = counts[index] if counts is not None else (record.wins, record.losses, record.draws)
        total = wins + losses + draws
        points[record.row, record.column] += wins + 0.5 * draws
        points[record.column, record.row] += losses + 0.5 * draws
        games[record.row, record.column] += total
        games[record.column, record.row] += total
    return points, games


def fit_bradley_terry(
    points: np.ndarray,
    games: np.ndarray,
    prior_games: float = 1.0,
    iterations: int = 10000,
    tolerance: float = 1e-10,
) -> np.ndarray:
    """Fit Bradley-Terry log-strengths with Hunter's MM algorithm.

    ``prior_games`` adds that many virtual drawn games to every played pair, which keeps
    ratings finite when an agent wins or loses every game against an opponent.
    """
    played = games > 0
    points = points + 0.5 * prior_games * played
    games = games + prior_games * played
    total_points = points.sum(axis=1)
    if np.any(total_points <= 0):
        raise ValueError("Every agent needs at least one game to be rated")
    strength = np.ones(points.shape[0])
    for _ in range(iterations):
        denominator = (games / (strength[:, None] + strength[None, :])).sum(axis=1)
        updated = total_points / denominator
        updated /= np.exp(np.mean(np.log(updated)))
        if np.max(np.abs(np.log(updated) - np.log(strength))) < tolerance:
            strength = updated
            break
        strength = updated
    return np.log(strength)


def elo_from_log_strengths(log_strengths: np.ndarray, anchor: int | None) -> np.ndarray:
    elo = ELO_PER_NAT * log_strengths
    return elo - (elo[anchor] if anchor is not None else elo.mean())


def bootstrap_elo(
    agent_count: int,
    records: Sequence[PairRecord],
    anchor: int | None,
    samples: int,
    seed: int,
) -> np.ndarray:
    """Parametric bootstrap: resample each pair's win/loss/draw counts and refit."""
    random = np.random.default_rng(seed)
    results = np.zeros((samples, agent_count))
    for sample in range(samples):
        counts = np.asarray(
            [
                random.multinomial(record.games, np.asarray([record.wins, record.losses, record.draws]) / record.games)
                for record in records
            ]
        )
        points, games = _pair_matrices(agent_count, records, counts)
        results[sample] = elo_from_log_strengths(fit_bradley_terry(points, games), anchor)
    return results


# --------------------------------------------------------------------------- reporting


def build_report(
    agents: Sequence[Agent],
    records: Sequence[PairRecord],
    games_per_seat: int,
    seed: int,
    deck_size: int,
    bootstrap_samples: int = 200,
    ties: str = "carry",
    order: str = "hidden",
) -> dict:
    names = [agent.name for agent in agents]
    anchor = names.index("random") if "random" in names else None
    points, games = _pair_matrices(len(agents), records)
    elo = elo_from_log_strengths(fit_bradley_terry(points, games), anchor)
    if bootstrap_samples > 0:
        samples = bootstrap_elo(len(agents), records, anchor, bootstrap_samples, seed + 1)
        lower, upper = np.quantile(samples, 0.025, axis=0), np.quantile(samples, 0.975, axis=0)
    else:
        lower, upper = elo, elo

    matrix: dict[str, dict[str, dict[str, float | int]]] = {name: {} for name in names}
    for record in records:
        row, column = names[record.row], names[record.column]
        matrix[row][column] = {
            "scoreRate": round(record.score_rate, 4),
            "meanMargin": round(record.mean_margin, 2),
            "wins": record.wins,
            "losses": record.losses,
            "draws": record.draws,
        }
        matrix[column][row] = {
            "scoreRate": round(1.0 - record.score_rate, 4),
            "meanMargin": round(-record.mean_margin, 2),
            "wins": record.losses,
            "losses": record.wins,
            "draws": record.draws,
        }

    entries = []
    for index, name in enumerate(names):
        opponents = matrix[name].values()
        entries.append(
            {
                "name": name,
                "elo": round(float(elo[index]), 1),
                "elo95CI": [round(float(lower[index]), 1), round(float(upper[index]), 1)],
                "meanScoreRate": round(float(np.mean([item["scoreRate"] for item in opponents])), 4),
                "games": int(games[index].sum()),
            }
        )
    entries.sort(key=lambda entry: entry["elo"], reverse=True)
    return {
        "schemaVersion": 1,
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "seed": seed,
        "deckSize": deck_size,
        "ties": ties,
        "prizeOrder": order,
        "gamesPerSeat": games_per_seat,
        "ratingModel": "bradley-terry, draws = half win, elo scale",
        "anchor": "random" if anchor is not None else "mean",
        "bootstrapSamples": bootstrap_samples,
        "ratings": entries,
        "matrix": matrix,
    }


def render_markdown(report: dict) -> str:
    ranked = [entry["name"] for entry in report["ratings"]]
    lines = [
        "# League evaluation",
        "",
        f"- Created: {report['createdAt']}",
        f"- Deck size: {report['deckSize']} · ties: {report.get('ties', 'carry')} · prize order: {report.get('prizeOrder', 'hidden')} · games per seat per pair: {report['gamesPerSeat']} · seed: {report['seed']}",
        f"- Ratings: {report['ratingModel']}, anchored at {report['anchor']} = 0, "
        f"95% CI from {report['bootstrapSamples']} bootstrap samples",
        "",
        "## Ratings",
        "",
        "| # | Agent | Elo | 95% CI | Mean score rate |",
        "|---|---|---:|---|---:|",
    ]
    for position, entry in enumerate(report["ratings"], start=1):
        low, high = entry["elo95CI"]
        lines.append(f"| {position} | {entry['name']} | {entry['elo']:+.0f} | {low:+.0f} … {high:+.0f} | {entry['meanScoreRate']:.3f} |")
    lines += [
        "",
        "## Head-to-head",
        "",
        "Row player's score rate against the column player (win = 1, draw = ½), with the mean point margin in brackets.",
        "",
        "| vs | " + " | ".join(ranked) + " |",
        "|---|" + "---:|" * len(ranked),
    ]
    for row in ranked:
        cells = []
        for column in ranked:
            if row == column:
                cells.append("—")
            else:
                item = report["matrix"][row][column]
                cells.append(f"{item['scoreRate']:.2f} ({item['meanMargin']:+.1f})")
        lines.append(f"| **{row}** | " + " | ".join(cells) + " |")
    return "\n".join(lines) + "\n"


def run_league(
    agents: Sequence[Agent],
    games_per_seat: int,
    seed: int,
    output_dir: Path,
    deck_size: int = 13,
    bootstrap_samples: int = 200,
    progress: Callable[[str], None] | None = print,
    workers: int = 1,
    ties: str = "carry",
    order: str = "hidden",
) -> Path:
    """A round robin. Under ``order`` "open" (plan 6.7, open hand) the prize order is public, so
    open-hand (v3) agents may read it; in a hidden-order league they would be cheating, so they are refused."""
    from .arena import observation_version
    from .environment import check_order

    if len(agents) < 2:
        raise ValueError("A league needs at least two agents")
    if check_order(order) == "hidden" and any(observation_version(agent) >= 3 for agent in agents):
        raise ValueError("Open-hand agents see the prize order; play them in an open league (--order open)")
    records = round_robin(agents, games_per_seat, seed, deck_size, progress, workers, ties)
    report = build_report(agents, records, games_per_seat, seed, deck_size, bootstrap_samples, ties, order)
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "league.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    markdown_path = output_dir / "league.md"
    markdown_path.write_text(render_markdown(report), encoding="utf-8")
    return markdown_path
