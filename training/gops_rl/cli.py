from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

from .agents import HEURISTICS
from .environment import PRIZE_ORDERS, TIE_RULES
from .arena import evaluate_run
from .contracts import write_fixtures
from .export import export_release
from .league_eval import parse_agent_spec, run_league
from .ppo import resolve_device, train
from .release import ReleaseGates, run_release
from .parallel import ParallelAgent, default_workers, parallel_if_worthwhile
from .probe import ProbeSettings, probe_report, write_probe_report
from .solver import ExactSolver, ExactSolverAgent, describe_solution, exploitability_report, render_exploitability_markdown
from .value_iteration import train_values
from .vector_env import REWARD_KINDS, benchmark


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="gops-rl", description="Train and release GOPS self-play policies")
    commands = parser.add_subparsers(dest="command", required=True)

    train_parser = commands.add_parser("train", help="Train a masked PPO policy in a self-play league")
    train_parser.add_argument("--config", type=Path, default=Path("training/configs/ppo.yaml"))
    train_parser.add_argument("--run-dir", type=Path, default=Path("training/runs/latest"))
    train_parser.add_argument("--device", choices=["auto", "cpu", "cuda"], default="auto")
    train_parser.add_argument("--resume", type=Path)

    evaluation_parser = commands.add_parser("evaluate", help="Evaluate and rank policy checkpoints")
    evaluation_parser.add_argument("--run-dir", type=Path, required=True)
    evaluation_parser.add_argument("--games", type=int, default=10000)
    evaluation_parser.add_argument("--seed", type=int, default=9182)
    evaluation_parser.add_argument("--device", choices=["auto", "cpu", "cuda"], default="auto")
    evaluation_parser.add_argument("--updates", type=int, nargs="+", help="Evaluate specific checkpoint update numbers")

    league_parser = commands.add_parser(
        "league",
        help="Round-robin league with Bradley-Terry Elo ratings",
        description=(
            "Play every pair of agents on identical deals from both seats and fit Elo ratings. "
            "Agent specs look like [label=]kind[:path][@temperature], where kind is a heuristic "
            f"({', '.join(HEURISTICS)}), ckpt:<file.pt>, onnx:<file.onnx>, mlp:<file.gmlp>, search:<file.pt>, "
            "search-endgame:<file.pt> (search with the last 5 rounds solved exactly), exploit:<file.pt>[@p[,safety]] "
            "(search-endgame exploiting an opponent model with weight p and a risk budget), or release:<models dir>."
        ),
    )
    league_parser.add_argument("--agent", dest="agents", action="append", default=[], metavar="SPEC", help="Add an agent (repeatable)")
    league_parser.add_argument(
        "--heuristics",
        nargs="*",
        default=None,
        metavar="NAME",
        help="Heuristic baselines to include (default: all; pass with no names for none)",
    )
    league_parser.add_argument(
        "--release",
        type=Path,
        default=None,
        help="Include every tier from a web models directory (default: web/public/models when no --agent is given)",
    )
    league_parser.add_argument("--games", type=int, default=2000, help="Games per seat for each pair")
    league_parser.add_argument("--seed", type=int, default=9182)
    league_parser.add_argument("--deck-size", type=int, default=13)
    league_parser.add_argument("--ties", choices=TIE_RULES, default="carry", help="What happens to a tied prize (plan 6.7)")
    league_parser.add_argument("--order", choices=PRIZE_ORDERS, default="hidden", help="Whether the prize order is public (open hand, plan 6.7)")
    league_parser.add_argument("--bootstrap", type=int, default=200, help="Bootstrap samples for rating intervals")
    league_parser.add_argument("--workers", type=int, default=1, help="Play pairs in this many processes (same results as 1)")
    league_parser.add_argument("--device", choices=["auto", "cpu", "cuda"], default="cpu")
    league_parser.add_argument("--output", type=Path, default=Path("training/reports/league"))

    bench_parser = commands.add_parser("bench-env", help="Compare games/s of the reference and vectorized environments")
    bench_parser.add_argument("--games", type=int, default=4096, help="Games for the vectorized environment")
    bench_parser.add_argument("--reference-games", type=int, default=1024, help="Games for the reference environment")
    bench_parser.add_argument("--deck-size", type=int, default=13)

    commands.add_parser("write-fixtures", help="Regenerate the cross-runtime fixtures in contracts/fixtures")

    value_parser = commands.add_parser("train-value", help="Train a value network for depth-1 search by equilibrium value iteration")
    value_parser.add_argument("--config", type=Path, default=Path("training/configs/value-deck5.yaml"))
    value_parser.add_argument("--run-dir", type=Path, default=Path("training/runs/value-latest"))
    value_parser.add_argument("--device", choices=["auto", "cpu", "cuda"], default="cpu")
    value_parser.add_argument("--resume", type=Path, help="Continue from a checkpoint saved by train-value")

    solve_parser = commands.add_parser("solve", help="Solve a small deck exactly and print the equilibrium opening")
    solve_parser.add_argument("--deck-size", type=int, default=5)
    solve_parser.add_argument("--reward", choices=REWARD_KINDS, default="win_loss")

    exploit_parser = commands.add_parser(
        "exploitability",
        help="Exact best-response exploitability of agents on a small deck",
        description="Agent specs are the same as for league. Feasible up to about 6 cards.",
    )
    exploit_parser.add_argument("--agent", dest="agents", action="append", default=[], metavar="SPEC", help="Add an agent (repeatable)")
    exploit_parser.add_argument("--checkpoints", type=Path, help="Add every checkpoint-*.pt in this directory")
    exploit_parser.add_argument("--heuristics", nargs="*", default=None, metavar="NAME", help="Heuristics to include (default: all)")
    exploit_parser.add_argument("--deck-size", type=int, default=5)
    exploit_parser.add_argument("--reward", choices=REWARD_KINDS, default="win_loss")
    exploit_parser.add_argument("--versus-games", type=int, default=1000, help="Games per seat against the exact solver (0 to skip)")
    exploit_parser.add_argument("--seed", type=int, default=9182)
    exploit_parser.add_argument("--device", choices=["auto", "cpu", "cuda"], default="cpu")
    exploit_parser.add_argument("--output", type=Path, help="Write exploitability.json and exploitability.md here")

    probe_parser = commands.add_parser(
        "probe",
        help="Best-response probe: train a fresh PPO agent against each frozen agent",
        description="Agent specs are the same as for league. The score is a lower bound on how exploitable each agent is.",
    )
    probe_parser.add_argument("--agent", dest="agents", action="append", default=[], metavar="SPEC", help="Add an agent (repeatable)")
    probe_parser.add_argument("--deck-size", type=int, default=13)
    probe_parser.add_argument("--updates", type=int, default=ProbeSettings.updates)
    probe_parser.add_argument("--games-per-update", type=int, default=ProbeSettings.games_per_update)
    probe_parser.add_argument("--reward", choices=REWARD_KINDS, default=ProbeSettings.reward)
    probe_parser.add_argument("--evaluation-games", type=int, default=ProbeSettings.evaluation_games, help="Held-out deals per seat")
    probe_parser.add_argument("--seed", type=int, default=ProbeSettings.seed)
    probe_parser.add_argument("--exact", action="store_true", help="Also compute the exact exploitability (up to about 6 cards)")
    probe_parser.add_argument("--device", choices=["auto", "cpu", "cuda"], default="cpu")
    probe_parser.add_argument(
        "--workers",
        type=int,
        default=default_workers(),
        help="Processes that play a search bot's games (default: one per physical core, at most 8; 1 plays them in this "
        "process). Other agents always play in this process. The bids, and so the result, don't depend on it.",
    )
    probe_parser.add_argument("--output", type=Path, default=Path("training/reports/probe"))
    probe_parser.add_argument("--save-learners", action="store_true", help="Keep each learner's best snapshot as learner-<n>.pt in --output")

    teach_parser = commands.add_parser(
        "echo-teach",
        help="Teach Echo (the adaptive Expert) a habit over a run of matches and save the history (plan 6.11)",
        description="The history file is an agent spec for probe and league: echo:<output>/history.json is Echo frozen after it.",
    )
    teach_parser.add_argument("--teacher", required=True, metavar="SPEC", help="The player whose habit Echo learns (an agent spec)")
    teach_parser.add_argument("--matches", type=int, default=10)
    teach_parser.add_argument("--model", type=Path, default=Path("web/public/models/expert-v2.gmlp"), help="Echo's Expert file")
    teach_parser.add_argument("--seed", type=int, default=6110)
    teach_parser.add_argument("--output", type=Path, required=True)

    runs_parser = commands.add_parser(
        "echo-runs",
        help="Runs of teach-then-punish matches against Echo and the Expert on the same deals (plan 6.11)",
    )
    runs_parser.add_argument("--teacher", required=True, metavar="SPEC")
    runs_parser.add_argument("--punisher", required=True, metavar="SPEC", help="For example ckpt:<probe>/learner-1.pt@0 (greedy, as the probe plays)")
    runs_parser.add_argument("--teach-matches", type=int, default=10)
    runs_parser.add_argument("--punish-matches", type=int, default=10)
    runs_parser.add_argument("--runs", type=int, default=200)
    runs_parser.add_argument("--model", type=Path, default=Path("web/public/models/expert-v2.gmlp"))
    runs_parser.add_argument("--seed", type=int, default=6111)
    runs_parser.add_argument("--workers", type=int, default=default_workers(), help="Processes, each playing a share of the runs")
    runs_parser.add_argument("--output", type=Path, required=True)

    search_export_parser = commands.add_parser(
        "export-search",
        help="Write a value-iteration checkpoint as a browser search model (.gmlp with precomputed openings)",
    )
    search_export_parser.add_argument("--checkpoint", type=Path, default=Path("training/releases/value-deck13-i120.pt"))
    search_export_parser.add_argument("--output", type=Path, default=Path("training/releases/value-deck13-i120.gmlp"))
    search_export_parser.add_argument(
        "--endgame-cards", type=int, default=5, help="Solve the rest of the game exactly from this many cards per hand (0 = never, at most 6)"
    )

    tiers_parser = commands.add_parser(
        "export-tiers",
        help="Write the four browser tiers (persona, policy and Expert files) and manifest.json from a tier config (plan 2.3)",
    )
    tiers_parser.add_argument("--config", type=Path, default=Path("training/configs/tiers-v2.json"))
    tiers_parser.add_argument("--output", type=Path, default=Path("web/public/models"))

    release_parser = commands.add_parser(
        "release",
        help="Build the browser tiers from a tier config, run the league and the gates, and install them only if every gate passes (plan 1.7)",
        description=(
            "Stages the tiers of --config, plays them in a league with the heuristics, and checks three gates: "
            "each tier beats the one below by --min-adjacent-elo head to head; the score against noisy-match rises with every tier; "
            "the best-response probe of the top tier scores at most --max-probe-score. Only if all pass are the files and manifest "
            "copied to --output. The report goes to training/reports/release-<name>/. League and probe results are reused when "
            "nothing they depend on changed. Exits with status 1 when the release is refused."
        ),
    )
    release_parser.add_argument("--config", type=Path, default=Path("training/configs/tiers-v2.json"))
    release_parser.add_argument("--name", default="v2")
    release_parser.add_argument("--output", type=Path, default=Path("web/public/models"))
    release_parser.add_argument("--report-dir", type=Path, help="Default: training/reports/release-<name>")
    release_parser.add_argument("--games", type=int, default=3000, help="League games per seat for each pair")
    release_parser.add_argument("--seed", type=int, default=9182)
    release_parser.add_argument("--workers", type=int, default=default_workers(), help="Processes for the league's pairs")
    release_parser.add_argument("--probe-workers", type=int, default=4, help="Processes that play the probed Expert's games")
    release_parser.add_argument("--probe-updates", type=int, default=ProbeSettings.updates)
    release_parser.add_argument("--probe-games-per-update", type=int, default=ProbeSettings.games_per_update)
    release_parser.add_argument("--min-adjacent-elo", type=float, default=ReleaseGates.min_adjacent_elo)
    release_parser.add_argument("--max-probe-score", type=float, default=ReleaseGates.max_probe_score)
    release_parser.add_argument("--skip-probe", action="store_true", help="Don't run the probe; its gate then fails, so nothing is installed")
    release_parser.add_argument("--dry-run", action="store_true", help="Run everything but don't install, even if every gate passes")

    export_parser = commands.add_parser("export", help="Export selected policies to browser-ready ONNX")
    export_parser.add_argument("--run-dir", type=Path, required=True)
    export_parser.add_argument("--output", type=Path, default=Path("web/public/models"))
    export_parser.add_argument("--allow-uncalibrated", action="store_true")
    return parser


def _run_league_command(args: argparse.Namespace) -> Path:
    device = resolve_device(args.device)
    agents = []
    release = args.release
    if release is None and not args.agents:
        release = Path("web/public/models")
    if release is not None:
        manifest = json.loads((Path(release) / "manifest.json").read_text(encoding="utf-8"))
        played = (manifest.get("deckSize", 13), manifest.get("ties", "carry"), manifest.get("prizeOrder", "hidden"))
        if played != (args.deck_size, args.ties, args.order):
            raise SystemExit(
                f"{release} plays {played[0]} cards with ties {played[1]} and a {played[2]} prize order; "
                f"pass --deck-size, --ties and --order to match (got {args.deck_size}, {args.ties}, {args.order})"
            )
        agents += parse_agent_spec(f"release:{release}", device, args.seed)
    for index, spec in enumerate(args.agents, start=1):
        agents += parse_agent_spec(spec, device, args.seed + index)
    heuristics = list(HEURISTICS) if args.heuristics is None else args.heuristics
    for name in heuristics:
        agents += parse_agent_spec(name, device, args.seed)
    print(f"League: {len(agents)} agents, {args.games} games per seat per pair: {', '.join(agent.name for agent in agents)}", flush=True)
    return run_league(
        agents,
        args.games,
        args.seed,
        args.output,
        args.deck_size,
        args.bootstrap,
        progress=lambda line: print(line, flush=True),
        workers=args.workers,
        ties=args.ties,
        order=args.order,
    )


def _run_exploitability_command(args: argparse.Namespace) -> str:
    device = resolve_device(args.device)
    agents = [ExactSolverAgent(ExactSolver(args.deck_size, args.reward), name="exact-solver")]
    heuristics = list(HEURISTICS) if args.heuristics is None else args.heuristics
    for name in heuristics:
        agents += parse_agent_spec(name, device)
    for spec in args.agents:
        agents += parse_agent_spec(spec, device)
    if args.checkpoints:
        for checkpoint in sorted(args.checkpoints.glob("checkpoint-*.pt")):
            agents += parse_agent_spec(f"ckpt:{checkpoint}", device)
    report = exploitability_report(
        agents, args.deck_size, args.reward, args.versus_games, args.seed, progress=lambda line: print(line, flush=True)
    )
    markdown = render_exploitability_markdown(report)
    if args.output:
        args.output.mkdir(parents=True, exist_ok=True)
        (args.output / "exploitability.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        (args.output / "exploitability.md").write_text(markdown, encoding="utf-8")
    return markdown


def _run_probe_command(args: argparse.Namespace) -> Path:
    if not args.agents:
        raise SystemExit("probe needs at least one --agent")
    device = resolve_device(args.device)
    agents = []
    for index, spec in enumerate(args.agents, start=1):
        seed = args.seed + index
        built = parse_agent_spec(spec, device, seed)
        agents += [parallel_if_worthwhile(agent, spec, args.workers, seed, position, str(device)) for position, agent in enumerate(built)]
    settings = ProbeSettings(
        deck_size=args.deck_size,
        updates=args.updates,
        games_per_update=args.games_per_update,
        reward=args.reward,
        evaluation_games=args.evaluation_games,
        seed=args.seed,
    )
    try:
        report = probe_report(
            agents, settings, device, args.exact, progress=lambda line: print(line, flush=True), save_dir=args.output if args.save_learners else None
        )
    finally:
        for agent in agents:
            if isinstance(agent, ParallelAgent):
                agent.close()
    return write_probe_report(report, args.output)


def main() -> None:
    args = build_parser().parse_args()
    if args.command == "train":
        result = train(args.config, args.run_dir, args.device, args.resume)
    elif args.command == "evaluate":
        result = evaluate_run(
            args.run_dir,
            args.games,
            resolve_device(args.device),
            args.seed,
            set(args.updates) if args.updates else None,
        )
    elif args.command == "league":
        result = _run_league_command(args)
    elif args.command == "train-value":
        result = train_values(args.config, args.run_dir, resolve_device(args.device), progress=lambda line: print(line, flush=True), resume=args.resume)
    elif args.command == "solve":
        started = time.perf_counter()
        solver = ExactSolver(args.deck_size, args.reward)
        solver.game_value()
        result = describe_solution(solver, time.perf_counter() - started)
    elif args.command == "exploitability":
        result = _run_exploitability_command(args)
    elif args.command == "probe":
        result = _run_probe_command(args)
    elif args.command == "echo-teach":
        from .echo_probe import write_teaching

        result = write_teaching(args.output, args.teacher, args.matches, args.seed, args.model)
    elif args.command == "echo-runs":
        from .echo_probe import echo_runs, write_runs_report

        report = echo_runs(
            args.teacher, args.punisher, args.teach_matches, args.punish_matches, args.runs, args.seed, args.workers, args.model,
            progress=lambda line: print(line, flush=True),
        )
        result = write_runs_report(report, args.output)
    elif args.command == "export-search":
        from .search import export_search_model

        result = json.dumps(export_search_model(args.checkpoint, args.output, args.endgame_cards), indent=2)
    elif args.command == "export-tiers":
        from .tiers import export_tiers

        result = export_tiers(args.config, args.output)
    elif args.command == "release":
        report_dir = args.report_dir or Path(f"training/reports/release-{args.name}")
        outcome = run_release(
            args.config,
            args.name,
            args.output,
            report_dir,
            args.games,
            args.seed,
            args.workers,
            args.probe_workers,
            ProbeSettings(updates=args.probe_updates, games_per_update=args.probe_games_per_update, seed=args.seed),
            ReleaseGates(args.min_adjacent_elo, args.max_probe_score),
            args.skip_probe,
            args.dry_run,
            progress=lambda line: print(line, flush=True),
        )
        print((report_dir / "release.md").read_text(encoding="utf-8").encode("ascii", "replace").decode("ascii"))
        if not outcome["passed"]:
            raise SystemExit(f"Release refused: {', '.join(g['gate'] for g in outcome['gates'] if not g['passed'])}. See {report_dir / 'release.md'}")
        result = f"Release {args.name} {'installed in ' + args.output.as_posix() if outcome['installed'] else 'passed (dry run, nothing installed)'}"
    elif args.command == "write-fixtures":
        result = write_fixtures()
    elif args.command == "bench-env":
        rates = benchmark(args.games, args.deck_size, reference_games=args.reference_games)
        result = (
            f"reference {rates['referenceGamesPerSecond']:,.0f} games/s, "
            f"vectorized {rates['vectorGamesPerSecond']:,.0f} games/s, speedup {rates['speedup']:.1f}x"
        )
    else:
        result = export_release(args.run_dir, args.output, args.allow_uncalibrated)
    print(result)
