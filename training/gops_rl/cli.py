from __future__ import annotations

import argparse
from pathlib import Path

from .agents import HEURISTICS
from .arena import evaluate_run
from .contracts import write_fixtures
from .export import export_release
from .league_eval import parse_agent_spec, run_league
from .ppo import resolve_device, train
from .vector_env import benchmark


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
            f"({', '.join(HEURISTICS)}), ckpt:<file.pt>, onnx:<file.onnx>, or release:<models dir>."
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
    league_parser.add_argument("--bootstrap", type=int, default=200, help="Bootstrap samples for rating intervals")
    league_parser.add_argument("--device", choices=["auto", "cpu", "cuda"], default="cpu")
    league_parser.add_argument("--output", type=Path, default=Path("training/reports/league"))

    bench_parser = commands.add_parser("bench-env", help="Compare games/s of the reference and vectorized environments")
    bench_parser.add_argument("--games", type=int, default=4096, help="Games for the vectorized environment")
    bench_parser.add_argument("--reference-games", type=int, default=1024, help="Games for the reference environment")
    bench_parser.add_argument("--deck-size", type=int, default=13)

    commands.add_parser("write-fixtures", help="Regenerate the cross-runtime fixtures in contracts/fixtures")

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
    )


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
