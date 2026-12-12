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


def search_positions(seed: int = 2101) -> list[VectorGOPSEnvironment]:
    """One-game environments at the fixture's positions: seeded deals played with random bids,
    where about a quarter of the rounds are forced ties so carried pots are covered."""
    random = np.random.default_rng(seed)
    positions = []
    for round_number in SEARCH_ROUNDS:
        environment = VectorGOPSEnvironment()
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


def write_fixtures() -> Path:
    OBSERVATION_FIXTURE.write_text(json.dumps(observation_fixture(), indent=1) + "\n", encoding="utf-8")
    MLP_FIXTURE.write_text(json.dumps(mlp_fixture(), indent=1) + "\n", encoding="utf-8")
    SEARCH_FIXTURE.write_text(json.dumps(search_fixture()) + "\n", encoding="utf-8")
    return OBSERVATION_FIXTURE
