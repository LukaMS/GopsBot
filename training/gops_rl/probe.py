"""Best-response probe: how far can a fresh learner beat one frozen agent? (plan 0.3)

The exact best response of ``solver.best_response`` only works up to about 6 cards. At 13 cards the
next best thing is to train one: a new PPO agent plays nothing but the frozen target for a fixed
budget, and its score rate is the number. Against a frozen target GOPS is a plain single-agent
problem, so PPO doesn't have the cycling trouble it has in self-play (plan 1.6).

A trained response proves only a lower bound: the target is at least this exploitable, and
possibly more. ``--exact`` on small decks shows how much of the true exploitability the probe finds.

Three sets of deals are kept apart: training deals, the deals that pick the best snapshot, and the
held-out deals behind the reported number, so choosing a snapshot doesn't flatter the result.
"""

from __future__ import annotations

import copy
import json
import time
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

import numpy as np
import torch

from .agents import Agent, reseed
from .arena import bootstrap_interval_from_counts, play_matchup
from .environment import observation_size
from .model import ActorCritic
from .opponents import OpponentGroup
from .ppo import PPOConfig, collect_rollout, linear_schedule, ppo_update, set_global_seed
from .solver import best_response, score_against

# Added to the seed for the held-out deals; snapshot checks use seed + update, always far below this.
HELD_OUT_OFFSET = 1_000_000


@dataclass(frozen=True)
class ProbeSettings:
    """The budget. Compare agents only at the same settings: a bigger budget finds more."""

    deck_size: int = 13
    updates: int = 300
    games_per_update: int = 512
    reward: str = "win_loss"
    hidden_size: int = 128
    hidden_layers: int = 2
    # The learner is checked this many times, evenly spaced, on check_games deals per seat.
    checks: int = 6
    check_games: int = 500
    # Deals per seat for the reported score.
    evaluation_games: int = 2000
    seed: int = 9182

    def __post_init__(self) -> None:
        if min(self.updates, self.games_per_update, self.checks, self.check_games, self.evaluation_games) < 1:
            raise ValueError("Probe budgets must be positive")

    def ppo_config(self) -> PPOConfig:
        return PPOConfig(
            seed=self.seed,
            deck_size=self.deck_size,
            hidden_size=self.hidden_size,
            hidden_layers=self.hidden_layers,
            updates=self.updates,
            episodes_per_update=self.games_per_update,
            reward=self.reward,
        )


class GreedyPolicy:
    """The learner's most likely bid. A fixed target always has a deterministic best response."""

    name = "probe"

    def __init__(self, model: ActorCritic, device: torch.device):
        self.model = model
        self.device = device
        self.observation_version = model.observation_version

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        del state, players
        with torch.no_grad():
            distribution, _ = self.model.distribution(
                torch.as_tensor(observations, device=self.device),
                torch.as_tensor(legal_masks, device=self.device),
            )
            return distribution.probs.argmax(dim=1).cpu().numpy() + 1


def best_response_probe(
    target: Agent,
    settings: ProbeSettings,
    device: torch.device | None = None,
    progress: Callable[[str], None] | None = None,
    save_path: Path | None = None,
) -> dict:
    """Train a fresh PPO agent against ``target`` and report its score on held-out deals.

    ``save_path`` keeps the best snapshot as a checkpoint; ``ckpt:<path>@0`` plays it greedily, as here.
    """
    device = device or torch.device("cpu")
    config = settings.ppo_config()
    started = time.perf_counter()
    set_global_seed(settings.seed)
    random_generator = np.random.default_rng(settings.seed)
    reseed(target, settings.seed + 1)

    model = ActorCritic(
        config.hidden_size, observation_size(config.observation_version), config.architecture, config.hidden_layers
    ).to(device)
    optimizer = torch.optim.Adam(model.parameters(), lr=config.learning_rate)
    group = OpponentGroup("target", target, settings.games_per_update)
    learner = GreedyPolicy(model, device)
    interval = max(1, settings.updates // settings.checks)

    best_check, best_state, best_update, curve = -1.0, None, 0, []
    for update in range(1, settings.updates + 1):
        rollout = collect_rollout(model, [group], config, device, random_generator)
        entropy = linear_schedule(config.entropy_coefficient, config.final_entropy_coefficient, update, settings.updates)
        ppo_update(model, optimizer, rollout, config, device, entropy)
        if update % interval == 0 or update == settings.updates:
            check = score_against(learner, target, settings.deck_size, settings.check_games, settings.seed + update)
            curve.append({"update": update, "games": update * settings.games_per_update, "score": round(check, 4)})
            if check > best_check:
                best_check, best_state, best_update = check, copy.deepcopy(model.state_dict()), update
            if progress:
                progress(f"  {target.name}: update {update:4d} score {check:.3f} ({time.perf_counter() - started:.0f}s)")

    model.load_state_dict(best_state)
    if save_path is not None:
        save_path.parent.mkdir(parents=True, exist_ok=True)
        torch.save({"model_state": best_state, "update": best_update, "config": asdict(config), "probeTarget": target.name}, save_path)
    reseed(target, settings.seed + 2)
    deals = settings.seed + HELD_OUT_OFFSET
    first = play_matchup(learner, target, settings.evaluation_games, deals, settings.deck_size)
    second = play_matchup(target, learner, settings.evaluation_games, deals, settings.deck_size)
    wins, losses, draws = first.wins + second.losses, first.losses + second.wins, first.draws + second.draws
    score = (wins + 0.5 * draws) / (wins + losses + draws)
    low, high = bootstrap_interval_from_counts(wins, losses, draws, settings.seed)
    return {
        "agent": target.name,
        "scoreRate": round(score, 4),
        "scoreRate95CI": [round(low, 4), round(high, 4)],
        # Same scale as the exact solver's exploitability under win_loss: 0 is unbeatable, 1 always loses.
        "exploitability": round(2 * score - 1, 4),
        "meanMargin": round((first.mean_score_difference - second.mean_score_difference) / 2, 2),
        "wins": wins,
        "losses": losses,
        "draws": draws,
        "bestUpdate": best_update,
        "curve": curve,
        "seconds": round(time.perf_counter() - started, 1),
    }


def probe_report(
    agents: list[Agent],
    settings: ProbeSettings,
    device: torch.device | None = None,
    exact: bool = False,
    progress: Callable[[str], None] | None = None,
    save_dir: Path | None = None,
) -> dict:
    """Probe each agent. ``exact`` adds the true exploitability, feasible up to about 6 cards.

    ``save_dir`` keeps each learner as ``learner-<n>.pt`` (n from 1, in the order of ``agents``).
    """
    rows = []
    for number, agent in enumerate(agents, start=1):
        save_path = None if save_dir is None else Path(save_dir) / f"learner-{number}.pt"
        row = best_response_probe(agent, settings, device, progress, save_path)
        if save_path is not None:
            row["learner"] = save_path.name
        row["exactExploitability"] = None
        if exact:
            row["exactExploitability"] = round(best_response(agent, settings.deck_size, "win_loss").value, 4)
        rows.append(row)
        if progress:
            progress(f"{agent.name}: probe score {row['scoreRate']:.3f}, exploitability {row['exploitability']:.3f} ({row['seconds']:.0f}s)")
    return {
        "schemaVersion": 1,
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "settings": asdict(settings),
        "agents": rows,
    }


def render_probe_markdown(report: dict) -> str:
    settings = report["settings"]
    games = settings["updates"] * settings["games_per_update"]
    has_exact = any(row["exactExploitability"] is not None for row in report["agents"])
    lines = [
        f"# Best-response probe, {settings['deck_size']}-card deck",
        "",
        f"- Created: {report['createdAt']}",
        f"- Budget: {settings['updates']} updates × {settings['games_per_update']} games = {games:,} training games, "
        f"{settings['reward']} reward, seed {settings['seed']}",
        f"- Score: a fresh PPO agent's greedy play against the frozen agent, over {settings['evaluation_games']:,} held-out deals per seat.",
        "- Exploitability is 2 × score − 1: 0 means the probe found no edge, 1 means it always wins. "
        "It's a lower bound, because a bigger budget can only find more.",
        "",
        "| Agent | Probe score | 95% CI | Exploitability |" + (" Exact |" if has_exact else "") + " Mean margin | Best update | Seconds |",
        "|---|---:|---|---:|" + ("---:|" if has_exact else "") + "---:|---:|---:|",
    ]
    for row in report["agents"]:
        low, high = row["scoreRate95CI"]
        exact = ""
        if has_exact:
            exact = f" {row['exactExploitability']:.3f} |" if row["exactExploitability"] is not None else " n/a |"
        lines.append(
            f"| {row['agent']} | {row['scoreRate']:.3f} | {low:.3f} … {high:.3f} | {row['exploitability']:.3f} |{exact} "
            f"{row['meanMargin']:+.1f} | {row['bestUpdate']} | {row['seconds']:.0f} |"
        )
    return "\n".join(lines) + "\n"


def write_probe_report(report: dict, output: Path) -> Path:
    output.mkdir(parents=True, exist_ok=True)
    (output / "probe.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    markdown = output / "probe.md"
    markdown.write_text(render_probe_markdown(report), encoding="utf-8")
    return markdown
