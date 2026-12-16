"""Cross-runtime fixtures in ``contracts/fixtures`` that the Python and TypeScript tests share.

``observation-v2.json`` replays the seed-42 match and records, for every round, the bot's
observation (the bot is player 1, the human player 0) in observation v1 and v2. The web
encoder must reproduce it. Regenerate with ``python -m training.gops_rl write-fixtures``
after an intentional observation change, and bump the observation version when you do.
"""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any

import numpy as np
import torch

from .environment import LATEST_OBSERVATION_VERSION, OBSERVATION_SIZES, GOPSEnvironment, observation_size
from .mlp_format import encode_gmlp
from .model import ActorCritic
from .vector_env import VectorGOPSEnvironment

CONTRACTS = Path(__file__).resolve().parents[2] / "contracts"
FIXTURES = CONTRACTS / "fixtures"
MATCH_FIXTURE = FIXTURES / "seed-42-match.json"
OBSERVATION_FIXTURE = FIXTURES / "observation-v2.json"
MLP_FIXTURE = FIXTURES / "mlp-parity.json"
SEARCH_FIXTURE = FIXTURES / "search-parity.json"
ENDGAME_FIXTURE = FIXTURES / "endgame-parity.json"
TIER_FIXTURE = FIXTURES / "tier-parity.json"
QUICK_FIXTURE = FIXTURES / "quick-games.json"
ADAPTIVE_FIXTURE = FIXTURES / "adaptive-parity.json"
TIES_FIXTURE = FIXTURES / "ties-discard.json"
OPEN_FIXTURE = FIXTURES / "open-hand.json"
TIER_MODELS = CONTRACTS.parent / "web" / "public" / "models"
# The observation versions a standard (hidden-order) game can be seen in; v3 adds the prize order (open hand).
HIDDEN_ORDER_VERSIONS = (1, 2)
# The quick games (plan 6.7): each length's tiers live in their own folder with their own manifest.
QUICK_DECKS = (9, 7)
RELEASES = CONTRACTS.parent / "training" / "releases"
SEARCH_CHECKPOINT = RELEASES / "value-deck13-i120.pt"
SEARCH_MODEL = RELEASES / "value-deck13-i120.gmlp"

V2_FEATURES = [
    "Features 0-55 are observation v1. With own/opponent scores and P = 91 - own - opponent (points in play):",
    "56 scoreDifference = (own - opponent) / 91",
    "57 pointsInPlay = P / 91 (carried pot + current prize + unrevealed prizes)",
    "58 potShare = (carried pot + current prize) / P",
    "59 clinchNeed = max(0, floor((opponent + P - own) / 2) + 1) / 91 (above P / 91 means it cannot clinch)",
]


def observation_fixture() -> dict[str, Any]:
    match = json.loads(MATCH_FIXTURE.read_text(encoding="utf-8"))
    environment = GOPSEnvironment()
    environment.reset(match["seed"])
    rounds = []
    for human_bid, bot_bid in zip(match["humanBids"], match["botBids"], strict=True):
        rounds.append(
            {
                "round": environment.state.round_number,
                "bot": {
                    f"v{version}": [float(value) for value in environment.observe(1, version)]
                    for version in sorted(OBSERVATION_SIZES)
                },
            }
        )
        environment.step(human_bid, bot_bid)
    return {
        "schemaVersion": 1,
        "description": "Bot-seat observations (bot = player 1) before every round of the seed-42 match.",
        "source": "contracts/fixtures/seed-42-match.json",
        "latestVersion": LATEST_OBSERVATION_VERSION,
        "sizes": {f"v{version}": size for version, size in OBSERVATION_SIZES.items()},
        "v2Features": V2_FEATURES,
        "rounds": rounds,
    }


MLP_CASES = (
    {"name": "tanh-v1-24x2", "architecture": "tanh", "hidden_size": 24, "hidden_layers": 2, "observation_version": 1, "seed": 11},
    {"name": "relu-layernorm-v2-32x3", "architecture": "relu-layernorm", "hidden_size": 32, "hidden_layers": 3, "observation_version": 2, "seed": 12},
)
MLP_INPUTS = 6


def _random_model(case: dict[str, Any]) -> ActorCritic:
    model = ActorCritic(
        hidden_size=case["hidden_size"],
        observation_size=observation_size(case["observation_version"]),
        architecture=case["architecture"],
        hidden_layers=case["hidden_layers"],
    )
    rng = np.random.default_rng(case["seed"])
    gains = {f"{name}.weight" for name, module in model.named_modules() if isinstance(module, torch.nn.LayerNorm)}
    state = {}
    for key, tensor in model.state_dict().items():
        fresh = rng.normal(0.0, 0.5, size=tuple(tensor.shape))
        if key in gains:
            fresh = 1.0 + 0.3 * fresh  # LayerNorm gains stay near 1
        state[key] = torch.tensor(fresh, dtype=torch.float32)
    model.load_state_dict(state)
    return model.eval()


def mlp_fixture() -> dict[str, Any]:
    """Weight files for a tanh net and a LayerNorm net with PyTorch's outputs on fixed inputs.

    The web test decodes each file, runs its own forward pass and must agree to 1e-5. The
    weights come from NumPy's generator (not torch's), so the file bytes are reproducible.
    """
    cases = []
    for case in MLP_CASES:
        model = _random_model(case)
        rng = np.random.default_rng(case["seed"] + 100)
        inputs = rng.uniform(0.0, 1.0, size=(MLP_INPUTS, model.observation_size)).astype(np.float32)
        with torch.no_grad():
            logits, values = model(torch.from_numpy(inputs))
        cases.append({
            "name": case["name"],
            "architecture": case["architecture"],
            "observationVersion": case["observation_version"],
            "file": base64.b64encode(encode_gmlp(model)).decode("ascii"),
            "inputs": inputs.tolist(),
            "logits": logits.numpy().tolist(),
            "values": values.numpy().tolist(),
        })
    return {
        "schemaVersion": 1,
        "description": "Weight files (base64 .gmlp) and PyTorch outputs; the web MLP must match to 1e-5.",
        "tolerance": 1e-5,
        "cases": cases,
    }


# Rounds of the 50 search positions: a few openings and last rounds, four of every round between.
SEARCH_ROUNDS = (1, 1, 2, 2, 2, *[r for r in range(3, 13) for _ in range(4)], 13, 13, 13, 13, 13)


def search_positions(seed: int = 2101, rounds: tuple[int, ...] = SEARCH_ROUNDS, ties: str = "carry") -> list[VectorGOPSEnvironment]:
    """One-game environments at the fixture's positions: seeded deals played with random bids,
    where about a quarter of the rounds are forced ties so carried pots are covered."""
    random = np.random.default_rng(seed)
    positions = []
    for round_number in rounds:
        environment = VectorGOPSEnvironment(13, ties)
        environment.reset(np.asarray([random.integers(1, 2**31)], dtype=np.uint64))
        for _ in range(round_number - 1):
            own, rival = (np.nonzero(environment.hands[0, seat])[0] + 1 for seat in (0, 1))
            bid = int(random.choice(own))
            answer = bid if bid in rival and random.random() < 0.25 else int(random.choice(rival))
            environment.step(np.asarray([bid]), np.asarray([answer]))
        positions.append(environment)
    return positions


def search_fixture() -> dict[str, Any]:
    """Depth-1 search on 50 positions with the release value network (plan 2.1).

    The bot is seat 0. The web search decodes each observation, builds the same child
    positions, runs the shipped ``.gmlp`` and solves the matrix game; its strategies must match
    to 1e-3 and its payoff matrices to 1e-4.
    """
    from .export import _sha256
    from .search import ValueSearchAgent

    agent = ValueSearchAgent.from_checkpoint(SEARCH_CHECKPOINT, torch.device("cpu"))
    cases = []
    for environment in search_positions():
        observation = environment.observe(0, agent.observation_version)
        state = environment.view()
        cards, matrices = agent.payoff_matrices(observation, state, 0)
        strategies, values = agent.solve(observation, environment.legal_mask(0), state, 0)
        hands = environment.hands[0]
        cases.append({
            "round": int(state.round_number),
            "own": (np.nonzero(hands[0])[0] + 1).tolist(),
            "rival": (np.nonzero(hands[1])[0] + 1).tolist(),
            "unrevealed": (np.nonzero(environment.unrevealed_prizes[0])[0] + 1).tolist(),
            "prize": int(state.current_prize[0]),
            "carried": int(state.carried_pot[0]),
            "ownScore": int(state.scores[0, 0]),
            "rivalScore": int(state.scores[0, 1]),
            "observation": [float(value) for value in observation[0]],
            "cards": cards[0].tolist(),
            "matrix": matrices[0].tolist(),
            "strategy": strategies[0].tolist(),
            "value": float(values[0]),
        })
    return {
        "schemaVersion": 1,
        "description": "Depth-1 search (training/gops_rl/search.py) with the release value network on 50 positions; the bot is seat 0.",
        "model": SEARCH_MODEL.relative_to(CONTRACTS.parent).as_posix(),
        "sha256": _sha256(SEARCH_MODEL),
        "reward": agent.reward,
        "strategyTolerance": 1e-3,
        "matrixTolerance": 1e-4,
        "cases": cases,
    }


# The endgame fixture: (reward, tie-break, rounds). The first is what the browser plays (5 cards,
# from round 9); round 8 (6 cards) is the largest endgame the TS solver accepts. The others cover
# the other reward paths, including the win/loss shortcut for decided games when there is no tie-break.
ENDGAME_CONFIGS = (
    ("win_loss", 1e-3, (8, 8, *[r for r in range(9, 13) for _ in range(6)], 13, 13, 13)),
    ("win_loss", 0.0, (9, 9, 10, 10, 11, 11, 12, 12)),
    ("margin", 0.0, (9, 10, 11, 12)),
    ("mixed", 1e-3, (9, 10, 11, 12)),
)


def endgame_fixture() -> dict[str, Any]:
    """Exact endgame strategies (plan 2.2) on positions from seeded random games.

    The TS solver must reproduce each value and strategy. Both sides run the same arithmetic in
    the same order, so the tolerances are tight; a different equilibrium would show up as a
    large strategy difference.
    """
    from .solver import ExactSolver

    cases = []
    for index, (reward, tiebreak, rounds) in enumerate(ENDGAME_CONFIGS):
        solver = ExactSolver(13, reward, tiebreak=tiebreak)
        for environment in search_positions(3301 + index, rounds):
            state = environment.view()
            hands = environment.hands[0]
            own, rival = ((np.nonzero(hands[seat])[0] + 1).tolist() for seat in (0, 1))
            unrevealed = (np.nonzero(environment.unrevealed_prizes[0])[0] + 1).tolist()
            pot = int(state.current_prize[0] + state.carried_pot[0])
            margin = int(state.scores[0, 0] - state.scores[0, 1])
            mask = lambda cards: sum(1 << (card - 1) for card in cards)  # noqa: E731
            value, strategy = solver.strategy(mask(own), mask(rival), mask(unrevealed), pot, margin)
            cases.append({
                "reward": reward,
                "tiebreak": tiebreak,
                "round": int(state.round_number),
                "own": own,
                "rival": rival,
                "unrevealed": unrevealed,
                "pot": pot,
                "margin": margin,
                "decided": abs(margin) > pot + sum(unrevealed),
                "cards": list(strategy),
                "strategy": [float(p) for p in strategy.values()],
                "value": float(value),
            })
    return {
        "schemaVersion": 1,
        "description": "Exact endgame equilibria (training/gops_rl/solver.py ExactSolver, 13 cards); the bot is seat 0.",
        "valueTolerance": 1e-9,
        "strategyTolerance": 1e-6,
        "cases": cases,
    }


# Opponents of the Expert in the tier fixture, one game each: they push its budget and its opponent
# model in different directions (a prize matcher it reads at once, noise, a strong policy).
TIER_EXPERT_OPPONENTS = ("match-prize", "noisy-match", "random", "skilled")


def tier_fixture(models_dir: Path = TIER_MODELS) -> dict[str, Any]:
    """The shipped tiers (plan 2.3), as the browser must play them.

    - ``positions``: 40 positions from seeded random games (seat 0, about a quarter forced ties),
      with the bid distributions of the Beginner persona and the Casual and Skilled policies.
    - ``expert``: whole games of the Expert in seat 0 against several opponents. Every round
      records the Expert's observation, the risk budget it used and its strategy. The Expert is
      stateful, so the web test replays each game in order with a fresh engine.
    """
    from .agents import HEURISTICS
    from .export import _sha256
    from .tiers import load_tier

    manifest = json.loads((models_dir / "manifest.json").read_text(encoding="utf-8"))
    entries = {entry["difficulty"]: entry for entry in manifest["models"]}
    tiers = {name: load_tier(models_dir / entry["file"], seed=31, name=name) for name, entry in entries.items()}

    positions = []
    for environment in search_positions(4401, tuple(r for r in range(1, 14) for _ in range(3)) + (13,)):
        state = environment.view()
        mask = environment.legal_mask(0)
        case = {
            "round": int(state.round_number),
            "prize": int(state.current_prize[0]),
            "carried": int(state.carried_pot[0]),
            "cards": (np.nonzero(mask[0])[0] + 1).tolist(),
            "observation": [float(value) for value in environment.observe(0, 2)[0]],
        }
        for name in ("beginner", "casual", "skilled"):
            agent = tiers[name]
            probabilities = agent.action_probabilities(environment.observe(0, agent.observation_version), mask, state, np.zeros(1, dtype=np.int64))
            case[name] = [float(probabilities[0, card - 1]) for card in case["cards"]]
        positions.append(case)

    opponents = [tiers["skilled"] if name == "skilled" else HEURISTICS[name](17) for name in TIER_EXPERT_OPPONENTS]
    rounds = expert_games(tiers["expert"], opponents, 13, 5501)

    return {
        "schemaVersion": 1,
        "description": "The shipped tiers (training/gops_rl/tiers.py): persona and policy distributions, and Expert games replayed round by round; the bot is seat 0.",
        "files": {name: {"file": entries[name]["file"], "sha256": _sha256(models_dir / entries[name]["file"])} for name in entries},
        "distributionTolerance": 1e-6,
        "strategyTolerance": 1e-3,
        "budgetTolerance": 1e-4,
        "positions": positions,
        "expert": [{"opponent": name, "rounds": rounds[game]} for game, name in enumerate(TIER_EXPERT_OPPONENTS)],
    }


def expert_games(expert, opponents: list, deck_size: int, seed: int, ties: str = "carry") -> list[list[dict[str, Any]]]:
    """Whole games of ``expert`` in seat 0, one against each opponent. Every round records the
    Expert's observation, the risk budget it used and its strategy, for the web test to replay."""
    from .search import sample_bids

    games = len(opponents)
    random = np.random.default_rng(seed)
    environment = VectorGOPSEnvironment(deck_size, ties)
    environment.reset(np.asarray(random.integers(1, 2**31, size=games), dtype=np.uint64))
    rounds: list[list[dict[str, Any]]] = [[] for _ in range(games)]
    for _ in range(deck_size):
        state = environment.view()
        observation = environment.observe(0, expert.observation_version)
        mask = environment.legal_mask(0)
        probabilities, values = expert.solve(observation, mask, state, np.zeros(games, dtype=np.int64))
        budgets = expert._budget.copy()
        bids = sample_bids(probabilities, mask, random)
        answers = np.empty(games, dtype=np.int64)
        for game, opponent in enumerate(opponents):
            version = getattr(opponent, "observation_version", 1)
            answers[game] = opponent.choose_batch(environment.observe(1, version), environment.legal_mask(1), state, np.ones(games, dtype=np.int64))[game]
        for game in range(games):
            cards = (np.nonzero(mask[game])[0] + 1).tolist()
            rounds[game].append({
                "round": int(state.round_number),
                "observation": [float(value) for value in observation[game]],
                "cards": cards,
                "budget": float(budgets[game]),
                "value": float(values[game]),
                "strategy": [float(probabilities[game, card - 1]) for card in cards],
                "bid": int(bids[game]),
                "rivalBid": int(answers[game]),
            })
        environment.step(bids, answers)
    return rounds


# Fixed bids for the quick-game matches: the player plays up the deck, the bot a permutation that
# ties three rounds (so pots carry) and wins the rest of them back and forth.
QUICK_MATCHES = {
    9: {"seed": 42, "humanBids": [1, 2, 3, 4, 5, 6, 7, 8, 9], "botBids": [9, 2, 3, 1, 5, 8, 7, 4, 6]},
    7: {"seed": 7, "humanBids": [1, 2, 3, 4, 5, 6, 7], "botBids": [7, 2, 1, 4, 3, 6, 5]},
}
QUICK_EXPERT_OPPONENTS = ("match-prize", "noisy-match", "random")


def quick_fixture(models_dir: Path = TIER_MODELS) -> dict[str, Any]:
    """The quick games (plan 6.7), as the browser must play them.

    - ``matches``: a seeded 9-card and 7-card match with fixed bids: the prize order, the bot's
      observation (v1 and v2) before every round, and the final result. The web engine and encoder
      must reproduce them.
    - ``experts``: for each quick game whose tiers are exported (``models/quick<N>/``), the Expert's
      file and whole games against three heuristics, replayed round by round as in ``tier_fixture``.
    """
    from .agents import HEURISTICS
    from .environment import shuffled_prizes
    from .export import _sha256
    from .tiers import load_tier

    matches = []
    for deck_size, match in QUICK_MATCHES.items():
        environment = GOPSEnvironment(deck_size)
        environment.reset(match["seed"])
        rounds = []
        for human_bid, bot_bid in zip(match["humanBids"], match["botBids"], strict=True):
            rounds.append({
                "round": environment.state.round_number,
                "bot": {f"v{version}": [float(value) for value in environment.observe(1, version)] for version in HIDDEN_ORDER_VERSIONS},
            })
            environment.step(human_bid, bot_bid)
        state = environment.state
        human, bot = state.scores
        matches.append({
            "deckSize": deck_size,
            **match,
            "prizeOrder": shuffled_prizes(match["seed"], deck_size),
            "rounds": rounds,
            "expected": {
                "humanScore": int(human),
                "botScore": int(bot),
                "carriedPot": int(state.carried_pot),
                "winner": "draw" if human == bot else "human" if human > bot else "bot",
            },
        })

    experts = []
    for deck_size in QUICK_DECKS:
        folder = models_dir / f"quick{deck_size}"
        if not (folder / "manifest.json").exists():
            continue
        manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
        entry = next(item for item in manifest["models"] if item["difficulty"] == "expert")
        expert = load_tier(folder / entry["file"], seed=31, name="expert")
        opponents = [HEURISTICS[name](17) for name in QUICK_EXPERT_OPPONENTS]
        rounds = expert_games(expert, opponents, deck_size, 6700 + deck_size)
        experts.append({
            "deckSize": deck_size,
            "file": f"quick{deck_size}/{entry['file']}",
            "sha256": _sha256(folder / entry["file"]),
            "games": [{"opponent": name, "rounds": rounds[game]} for game, name in enumerate(QUICK_EXPERT_OPPONENTS)],
        })

    return {
        "schemaVersion": 1,
        "description": "Quick games (plan 6.7): seeded 9- and 7-card matches with the bot's observations, and each quick Expert's games replayed round by round; the Expert is seat 0.",
        "strategyTolerance": 1e-3,
        "budgetTolerance": 1e-4,
        "matches": matches,
        "experts": experts,
    }


# The "ties discard" rule (plan 6.7): fixed bids that tie often, a model folder per length, and endgames.
TIES_MATCHES = (
    {"deckSize": 13, "seed": 42, "humanBids": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], "botBids": [1, 3, 2, 4, 13, 6, 7, 5, 9, 8, 11, 12, 10]},
    {"deckSize": 7, "seed": 7, "humanBids": [1, 2, 3, 4, 5, 6, 7], "botBids": [7, 2, 1, 4, 3, 6, 5]},
)
TIES_FOLDERS = {13: "discard", 9: "quick9-discard", 7: "quick7-discard"}
TIES_ENDGAMES = (("win_loss", 1e-3, (8, 9, 9, 10, 10, 11, 11, 12, 12, 13)), ("margin", 0.0, (9, 10, 11, 12)))


def ties_fixture(models_dir: Path = TIER_MODELS) -> dict[str, Any]:
    """The "ties discard" rule (plan 6.7), as the browser must play it.

    - ``matches``: seeded matches with fixed bids under the rule: the prize order, every round's
      result and the bot's observation (v1 and v2) before it, and the final result;
    - ``endgames``: exact endgame strategies under the rule (``ExactSolver(ties="discard")``) on
      positions reached by discard play;
    - ``experts``: for each length whose discard tiers are exported (``models/discard/``,
      ``models/quick<N>-discard/``), the Expert's games under the rule, replayed round by round;
    - ``tiers``: for the same folders, the Beginner, Casual and Skilled bid distributions on positions
      reached under the rule (plan 6.12: their personas bid over the prize with an ``offset``).
    """
    from .agents import HEURISTICS
    from .environment import shuffled_prizes
    from .export import _sha256
    from .solver import ExactSolver
    from .tiers import load_tier

    matches = []
    for match in TIES_MATCHES:
        environment = GOPSEnvironment(match["deckSize"], ties="discard")
        environment.reset(match["seed"])
        rounds = []
        for human_bid, bot_bid in zip(match["humanBids"], match["botBids"], strict=True):
            observation = {f"v{version}": [float(value) for value in environment.observe(1, version)] for version in HIDDEN_ORDER_VERSIONS}
            state = environment.step(human_bid, bot_bid)
            transition = state.history[-1]
            rounds.append({
                "round": transition.round_number,
                "bot": observation,
                "potValue": transition.pot_value,
                "winner": "tie" if transition.winner is None else "human" if transition.winner == 0 else "bot",
                "awarded": transition.awarded,
                "carriedAfter": transition.carried_after,
                "scores": list(transition.scores),
            })
        human, bot = environment.state.scores
        matches.append({
            **match,
            "prizeOrder": shuffled_prizes(match["seed"], match["deckSize"]),
            "rounds": rounds,
            "expected": {"humanScore": int(human), "botScore": int(bot), "winner": "draw" if human == bot else "human" if human > bot else "bot"},
        })

    endgames = []
    mask = lambda cards: sum(1 << (card - 1) for card in cards)  # noqa: E731
    for index, (reward, tiebreak, rounds_list) in enumerate(TIES_ENDGAMES):
        solver = ExactSolver(13, reward, tiebreak=tiebreak, ties="discard")
        for environment in search_positions(6701 + index, rounds_list, ties="discard"):
            state = environment.view()
            own, rival = ((np.nonzero(environment.hands[0, seat])[0] + 1).tolist() for seat in (0, 1))
            unrevealed = (np.nonzero(environment.unrevealed_prizes[0])[0] + 1).tolist()
            pot = int(state.current_prize[0] + state.carried_pot[0])
            margin = int(state.scores[0, 0] - state.scores[0, 1])
            value, strategy = solver.strategy(mask(own), mask(rival), mask(unrevealed), pot, margin)
            payoff = solver.payoff(mask(own), mask(rival), mask(unrevealed), pot, margin)
            endgames.append({
                "reward": reward,
                "tiebreak": tiebreak,
                "round": int(state.round_number),
                "own": own,
                "rival": rival,
                "unrevealed": unrevealed,
                "pot": pot,
                "margin": margin,
                "cards": list(strategy),
                "strategy": [float(p) for p in strategy.values()],
                "value": float(value),
                "payoff": [[float(x) for x in row] for row in payoff],
            })

    experts = []
    for deck_size, name in TIES_FOLDERS.items():
        folder = models_dir / name
        if not (folder / "manifest.json").exists():
            continue
        manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
        entry = next(item for item in manifest["models"] if item["difficulty"] == "expert")
        expert = load_tier(folder / entry["file"], seed=31, name="expert")
        opponents = [HEURISTICS[opponent](17) for opponent in QUICK_EXPERT_OPPONENTS]
        rounds = expert_games(expert, opponents, deck_size, 6800 + deck_size, ties="discard")
        experts.append({
            "deckSize": deck_size,
            "file": f"{name}/{entry['file']}",
            "sha256": _sha256(folder / entry["file"]),
            "games": [{"opponent": opponent, "rounds": rounds[game]} for game, opponent in enumerate(QUICK_EXPERT_OPPONENTS)],
        })

    tiers = []
    for deck_size, name in TIES_FOLDERS.items():
        folder = models_dir / name
        if not (folder / "manifest.json").exists():
            continue
        manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
        entries = {entry["difficulty"]: entry for entry in manifest["models"] if entry["difficulty"] in LOWER_TIERS}
        agents = {tier: load_tier(folder / entry["file"], seed=31, name=tier) for tier, entry in entries.items()}
        tiers.append({
            "deckSize": deck_size,
            "files": {tier: {"file": f"{name}/{entry['file']}", "sha256": _sha256(folder / entry["file"])} for tier, entry in entries.items()},
            "positions": discard_tier_positions(agents, deck_size, 6120 + deck_size),
        })

    return {
        "schemaVersion": 1,
        "description": "The ties-discard rule (plan 6.7): seeded matches with every round's result and the bot's observations, exact endgames under the rule, each discard Expert's games replayed round by round, and the lower tiers' bid distributions (plan 6.12); the bot is seat 1 in the matches and seat 0 elsewhere.",
        "valueTolerance": 1e-9,
        "endgameStrategyTolerance": 1e-6,
        "strategyTolerance": 1e-3,
        "budgetTolerance": 1e-4,
        "matches": matches,
        "endgames": endgames,
        "experts": experts,
        "distributionTolerance": 1e-6,
        "tiers": tiers,
    }


LOWER_TIERS = ("beginner", "casual", "skilled")


def discard_tier_positions(agents: dict, deck_size: int, seed: int, games: int = 4) -> list[dict[str, Any]]:
    """Every round of a few seeded discard games with random bids (about a third of them forced ties):
    the position as the browser sees it (prize, legal cards, v2 observation) and each tier's bid
    distribution there, from seat 0."""
    random = np.random.default_rng(seed)
    positions = []
    for _ in range(games):
        environment = VectorGOPSEnvironment(deck_size, "discard")
        environment.reset(np.asarray([random.integers(1, 2**31)], dtype=np.uint64))
        for _ in range(deck_size):
            state = environment.view()
            mask = environment.legal_mask(0)
            case: dict[str, Any] = {
                "round": int(state.round_number),
                "prize": int(state.current_prize[0]),
                "carried": int(state.carried_pot[0]),
                "cards": (np.nonzero(mask[0])[0] + 1).tolist(),
                "observation": [float(value) for value in environment.observe(0, 2)[0]],
            }
            for tier, agent in agents.items():
                probabilities = agent.action_probabilities(environment.observe(0, agent.observation_version), mask, state, np.zeros(1, dtype=np.int64))
                case[tier] = [float(probabilities[0, card - 1]) for card in case["cards"]]
            positions.append(case)
            own, rival = (np.nonzero(environment.hands[0, seat])[0] + 1 for seat in (0, 1))
            bid = int(random.choice(own))
            answer = bid if bid in rival and random.random() < 1 / 3 else int(random.choice(rival))
            environment.step(np.asarray([bid]), np.asarray([answer]))
    return positions


# Echo's history in the adaptive fixture (plan 6.11): the player's style and the rival's, per match, oldest first.
ADAPTIVE_HISTORY = (("hoarder", "random", 6101), ("hoarder", "random", 6102), ("noisy-match", "random", 6103), ("match-prize", "random", 6104))
ADAPTIVE_OPPONENTS = ("hoarder", "noisy-match", "aggressor")


def adaptive_fixture(models_dir: Path = TIER_MODELS) -> dict[str, Any]:
    """Echo (plans 6.5 and 6.11), as the browser must play it.

    - ``history``: four matches of a player (seat 0) as the browser saves them, newest first: the
      seed and every round's bids as (player, rival). The web replays them through ``playerBids``.
    - ``profile``: what Echo learns from them, the priors (the file's hypotheses, then the four
      habits) and each hypothesis's weighted log-likelihood (null for the equilibrium one).
    - ``games``: whole matches of Echo after that history (seat 0) against three heuristics,
      replayed round by round as in ``tier_fixture``.
    """
    from .adaptive import AdaptiveSearchAgent, MatchRecord, player_bids
    from .agents import HEURISTICS
    from .export import _sha256
    from .tiers import load_tier

    manifest = json.loads((models_dir / "manifest.json").read_text(encoding="utf-8"))
    entry = next(item for item in manifest["models"] if item["difficulty"] == "expert")
    echo = load_tier(models_dir / entry["file"], seed=31, name="echo", expert_class=AdaptiveSearchAgent)

    records, saved = [], []
    for player, rival, seed in ADAPTIVE_HISTORY:
        environment = VectorGOPSEnvironment(13)
        state = environment.reset(np.asarray([seed], dtype=np.uint64))
        agents = (HEURISTICS[player](seed), HEURISTICS[rival](seed + 1))
        for _ in range(13):
            bids = [agent.choose_batch(environment.observe(seat), environment.legal_mask(seat), state, np.full(1, seat)) for seat, agent in enumerate(agents)]
            state = environment.step(*bids)
        pairs = tuple((int(a), int(b)) for a, b in environment.bids[0])
        records.insert(0, MatchRecord(tuple(int(p) for p in environment.prize_order[0]), pairs))
        saved.insert(0, {"seed": seed, "style": player, "bids": [list(pair) for pair in pairs]})

    profile = echo.learn(records)
    assert profile is not None
    opponents = [HEURISTICS[name](17) for name in ADAPTIVE_OPPONENTS]
    rounds = expert_games(echo, opponents, 13, 6111)
    return {
        "schemaVersion": 1,
        "description": "Echo (training/gops_rl/adaptive.py): the profile learned from a saved history, and Echo's games after it replayed round by round; Echo is seat 0.",
        "file": entry["file"],
        "sha256": _sha256(models_dir / entry["file"]),
        "priorTolerance": 1e-9,
        "evidenceTolerance": 1e-7,
        "strategyTolerance": 1e-3,
        "budgetTolerance": 1e-4,
        "history": saved,
        "profile": {
            "bids": len(player_bids(records)),
            "priors": [float(value) for value in profile.priors],
            "evidence": [None if np.isnan(value) else float(value) for value in profile.evidence],
        },
        "games": [{"opponent": name, "rounds": rounds[game]} for game, name in enumerate(ADAPTIVE_OPPONENTS)],
    }


# Open hand (plan 6.7): the prize order dealt face up. A model folder per length and tie rule.
OPEN_MATCHES = (
    {"deckSize": 13, "seed": 4242, "ties": "carry", "humanBids": [13, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], "botBids": [1, 2, 13, 3, 5, 4, 6, 8, 7, 9, 12, 10, 11]},
    {"deckSize": 7, "seed": 77, "ties": "discard", "humanBids": [1, 2, 3, 4, 5, 6, 7], "botBids": [7, 2, 1, 4, 3, 6, 5]},
)
OPEN_FOLDERS = {
    (13, "carry"): "open",
    (9, "carry"): "quick9-open",
    (7, "carry"): "quick7-open",
    (13, "discard"): "discard-open",
    (9, "discard"): "quick9-discard-open",
    (7, "discard"): "quick7-discard-open",
}
# (reward, tiebreak, ties, rounds of the positions)
OPEN_ENDGAMES = (
    ("win_loss", 1e-3, "carry", (8, 9, 9, 10, 10, 11, 11, 12, 12, 13)),
    ("win_loss", 1e-3, "discard", (8, 9, 10, 11, 12)),
    ("margin", 0.0, "carry", (9, 10, 11, 12)),
)


def open_fixture(models_dir: Path = TIER_MODELS) -> dict[str, Any]:
    """Open hand (plan 6.7), as the browser must play it.

    - ``matches``: seeded open-hand matches with fixed bids: the prize order and the bot's v3
      observation (which lists the face-down prizes in reveal order) before every round;
    - ``endgames``: exact known-order endgames (``OrderedSolver``): strategy, value and payoff;
    - ``experts``: for each open-hand folder that is exported, the Expert's games, replayed round by round.
    """
    from .agents import HEURISTICS
    from .environment import shuffled_prizes
    from .export import _sha256
    from .solver import OrderedSolver
    from .tiers import load_tier

    matches = []
    for match in OPEN_MATCHES:
        environment = GOPSEnvironment(match["deckSize"], ties=match["ties"])
        environment.reset(match["seed"])
        rounds = []
        for human_bid, bot_bid in zip(match["humanBids"], match["botBids"], strict=True):
            rounds.append({"round": environment.state.round_number, "bot": [float(value) for value in environment.observe(1, 3)]})
            environment.step(human_bid, bot_bid)
        human, bot = environment.state.scores
        matches.append({**match, "prizeOrder": shuffled_prizes(match["seed"], match["deckSize"]), "rounds": rounds, "expected": {"humanScore": int(human), "botScore": int(bot)}})

    endgames = []
    mask = lambda cards: sum(1 << (card - 1) for card in cards)  # noqa: E731
    for index, (reward, tiebreak, ties, rounds_list) in enumerate(OPEN_ENDGAMES):
        solver = OrderedSolver(13, reward, tiebreak=tiebreak, ties=ties)
        for environment in search_positions(6901 + index, rounds_list, ties=ties):
            state = environment.view()
            own, rival = ((np.nonzero(environment.hands[0, seat])[0] + 1).tolist() for seat in (0, 1))
            order = [int(prize) for prize in environment.prize_order[0, state.round_number :]]
            pot = int(state.current_prize[0] + state.carried_pot[0])
            margin = int(state.scores[0, 0] - state.scores[0, 1])
            value, strategy = solver.strategy(mask(own), mask(rival), tuple(order), pot, margin)
            payoff = solver.payoff(mask(own), mask(rival), tuple(order), pot, margin)
            endgames.append({
                "reward": reward,
                "tiebreak": tiebreak,
                "ties": ties,
                "round": int(state.round_number),
                "own": own,
                "rival": rival,
                "order": order,
                "pot": pot,
                "margin": margin,
                "cards": list(strategy),
                "strategy": [float(p) for p in strategy.values()],
                "value": float(value),
                "payoff": [[float(x) for x in row] for row in payoff],
            })

    experts = []
    for (deck_size, ties), name in OPEN_FOLDERS.items():
        folder = models_dir / name
        if not (folder / "manifest.json").exists():
            continue
        manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
        entry = next(item for item in manifest["models"] if item["difficulty"] == "expert")
        expert = load_tier(folder / entry["file"], seed=37, name="expert")
        opponents = [HEURISTICS[opponent](19) for opponent in QUICK_EXPERT_OPPONENTS]
        rounds = expert_games(expert, opponents, deck_size, 7000 + deck_size + (50 if ties == "discard" else 0), ties=ties)
        experts.append({
            "deckSize": deck_size,
            "ties": ties,
            "file": f"{name}/{entry['file']}",
            "sha256": _sha256(folder / entry["file"]),
            "games": [{"opponent": opponent, "rounds": rounds[game]} for game, opponent in enumerate(QUICK_EXPERT_OPPONENTS)],
        })

    return {
        "schemaVersion": 1,
        "description": "Open hand (plan 6.7): seeded open-hand matches with the bot's v3 observations, exact known-order endgames, and each open-hand Expert's games replayed round by round; the bot is seat 1 in the matches and seat 0 elsewhere.",
        "endgameStrategyTolerance": 1e-6,
        "strategyTolerance": 1e-3,
        "budgetTolerance": 1e-4,
        "matches": matches,
        "endgames": endgames,
        "experts": experts,
    }


def write_fixtures() -> Path:
    OBSERVATION_FIXTURE.write_text(json.dumps(observation_fixture(), indent=1) + "\n", encoding="utf-8")
    MLP_FIXTURE.write_text(json.dumps(mlp_fixture(), indent=1) + "\n", encoding="utf-8")
    SEARCH_FIXTURE.write_text(json.dumps(search_fixture()) + "\n", encoding="utf-8")
    ENDGAME_FIXTURE.write_text(json.dumps(endgame_fixture()) + "\n", encoding="utf-8")
    if (TIER_MODELS / "manifest.json").exists():
        TIER_FIXTURE.write_text(json.dumps(tier_fixture()) + "\n", encoding="utf-8")
        ADAPTIVE_FIXTURE.write_text(json.dumps(adaptive_fixture()) + "\n", encoding="utf-8")
    QUICK_FIXTURE.write_text(json.dumps(quick_fixture()) + "\n", encoding="utf-8")
    TIES_FIXTURE.write_text(json.dumps(ties_fixture()) + "\n", encoding="utf-8")
    OPEN_FIXTURE.write_text(json.dumps(open_fixture()) + "\n", encoding="utf-8")
    return OBSERVATION_FIXTURE
