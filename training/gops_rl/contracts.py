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

CONTRACTS = Path(__file__).resolve().parents[2] / "contracts"
FIXTURES = CONTRACTS / "fixtures"
MATCH_FIXTURE = FIXTURES / "seed-42-match.json"
OBSERVATION_FIXTURE = FIXTURES / "observation-v2.json"
MLP_FIXTURE = FIXTURES / "mlp-parity.json"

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


def write_fixtures() -> Path:
    OBSERVATION_FIXTURE.write_text(json.dumps(observation_fixture(), indent=1) + "\n", encoding="utf-8")
    MLP_FIXTURE.write_text(json.dumps(mlp_fixture(), indent=1) + "\n", encoding="utf-8")
    return OBSERVATION_FIXTURE
