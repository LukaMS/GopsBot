"""Cross-runtime fixtures in ``contracts/fixtures`` that the Python and TypeScript tests share.

``observation-v2.json`` replays the seed-42 match and records, for every round, the bot's
observation (the bot is player 1, the human player 0) in observation v1 and v2. The web
encoder must reproduce it. Regenerate with ``python -m training.gops_rl write-fixtures``
after an intentional observation change, and bump the observation version when you do.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .environment import LATEST_OBSERVATION_VERSION, OBSERVATION_SIZES, GOPSEnvironment

CONTRACTS = Path(__file__).resolve().parents[2] / "contracts"
FIXTURES = CONTRACTS / "fixtures"
MATCH_FIXTURE = FIXTURES / "seed-42-match.json"
OBSERVATION_FIXTURE = FIXTURES / "observation-v2.json"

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


def write_fixtures() -> Path:
    OBSERVATION_FIXTURE.write_text(json.dumps(observation_fixture(), indent=1) + "\n", encoding="utf-8")
    return OBSERVATION_FIXTURE
