"""The browser's difficulty tiers as Python agents (plan 2.3).

The tiers differ by play style, not by how long a network trained:

- **Beginner**, a *persona*: bids near the prize (plus part of any carried pot) with a lot of noise,
  and now and then throws away one of its highest cards. Readable and beatable.
- **Casual**: a PPO policy sampled at a raised temperature and mixed with the Beginner persona.
  Plausible plays with obvious holes.
- **Skilled**: a PPO policy sampled at its own temperature. Punishes simple habits, no search.
- **Expert**: depth-1 search with the exact endgame, playing a restricted Nash response to an
  opponent model under a risk budget (``exploit.py``, plan 2.6).

Each tier ships as one file that the browser's worker reads (``web/src/bot/tiers.ts`` is the TS
twin), and ``load_tier`` builds the same engine from the same file, so the league measures what
players meet:

- a persona is a small JSON file: ``{"format": "gops-persona", "formatVersion": 1, "persona": {...}}``;
- a policy tier is a ``.gmlp`` whose header has ``play: {"temperature": T, "persona": {...},
  "personaWeight": m}``: the bid distribution is ``(1 - m) softmax(logits / T) + m persona``;
- Expert is a search ``.gmlp`` whose ``search`` header also has ``exploit`` (``exploitation``,
  ``safety``, ``levels``, ``lapse``, ``familyPrior``) and ``openingMatrices``, the 13 round-1 payoff
  matrices, so the browser can exploit from the first bid.

``contracts/fixtures/tier-parity.json`` pins the persona and policy distributions and the Expert's
round-by-round strategies on both sides.
"""

from __future__ import annotations

import json
import math
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
import torch

from .agents import _CARD_VALUES
from .mlp_format import MlpWeights, read_gmlp
from .model import ActorCritic
from .search import sample_bids

PERSONA_FORMAT = "gops-persona"
PERSONA_FORMAT_VERSION = 1


@dataclass(frozen=True)
class Persona:
    """A noisy prize matcher that sometimes wastes a high card.

    It aims at ``prize + carry_weight * carried pot + offset`` plus Gaussian noise of sd ``noise`` and
    plays the legal card nearest the aim. With probability ``waste`` it instead plays one of its
    ``waste_cards`` highest cards, uniformly. ``offset`` (plan 6.12) is written to the file only when
    it isn't 0, so personas without one keep their bytes.
    """

    noise: float = 2.0
    carry_weight: float = 0.5
    waste: float = 0.15
    waste_cards: int = 3
    offset: float = 0.0

    def __post_init__(self) -> None:
        if not self.noise > 0:
            raise ValueError("persona noise must be > 0")
        if not 0 <= self.waste <= 1:
            raise ValueError("persona waste must be in [0, 1]")
        if self.waste_cards < 1 or self.waste_cards > 13:
            raise ValueError("persona waste_cards must be in 1..13")
        if not math.isfinite(self.offset):
            raise ValueError("persona offset must be finite")

    def to_json(self) -> dict:
        data = {"noise": self.noise, "carryWeight": self.carry_weight, "waste": self.waste, "wasteCards": self.waste_cards}
        if self.offset != 0:
            data["offset"] = self.offset
        return data

    @classmethod
    def from_json(cls, data: dict) -> "Persona":
        return cls(float(data["noise"]), float(data["carryWeight"]), float(data["waste"]), int(data["wasteCards"]), float(data.get("offset", 0.0)))


def _normal_cdf(values: np.ndarray) -> np.ndarray:
    return torch.special.ndtr(torch.as_tensor(values, dtype=torch.float64)).numpy()


def persona_probabilities(persona: Persona, legal_masks: np.ndarray, prize: np.ndarray, carried: np.ndarray) -> np.ndarray:
    """Each game's bid distribution (N, 13) under ``persona``."""
    legal = legal_masks > 0
    count = legal.shape[0]
    values = _CARD_VALUES.astype(np.float64)
    # Card c wins when the noisy aim lands between the midpoints with its legal neighbours.
    below = np.maximum.accumulate(np.where(legal, values, -np.inf), axis=1)
    previous = np.concatenate([np.full((count, 1), -np.inf), below[:, :-1]], axis=1)
    above = np.minimum.accumulate(np.where(legal, values, np.inf)[:, ::-1], axis=1)[:, ::-1]
    following = np.concatenate([above[:, 1:], np.full((count, 1), np.inf)], axis=1)
    aim = (np.asarray(prize, dtype=np.float64) + persona.carry_weight * np.asarray(carried, dtype=np.float64) + persona.offset)[:, None]
    with np.errstate(invalid="ignore"):
        lower = _normal_cdf(((values + previous) / 2 - aim) / persona.noise)
        upper = _normal_cdf(((values + following) / 2 - aim) / persona.noise)
    matched = np.where(legal, upper - lower, 0.0)
    # The waste: uniform over the highest ``waste_cards`` legal cards.
    rank_from_top = np.cumsum(legal[:, ::-1], axis=1)[:, ::-1]
    top = legal & (rank_from_top <= persona.waste_cards)
    wasted = top / top.sum(axis=1, keepdims=True)
    return (1 - persona.waste) * matched + persona.waste * wasted


def policy_probabilities(logits: np.ndarray, legal_masks: np.ndarray, temperature: float) -> np.ndarray:
    """``softmax(logits / temperature)`` over the legal bids, in float64 (the browser does the same)."""
    legal = legal_masks > 0
    scaled = np.where(legal, np.asarray(logits, dtype=np.float64) / temperature, -np.inf)
    weights = np.exp(scaled - scaled.max(axis=1, keepdims=True))
    return weights / weights.sum(axis=1, keepdims=True)


class PersonaAgent:
    """Beginner: plays a ``Persona``."""

    observation_version = 1

    def __init__(self, persona: Persona | None = None, seed: int = 0, name: str = "persona"):
        self.persona = persona or Persona()
        self.name = name
        self.random = np.random.default_rng(seed)

    def reseed(self, seed: int) -> None:
        self.random = np.random.default_rng(seed)

    def action_probabilities(self, observations, legal_masks, state, players) -> np.ndarray:
        del observations, players
        return persona_probabilities(self.persona, legal_masks, state.current_prize, state.carried_pot)

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        return sample_bids(self.action_probabilities(observations, legal_masks, state, players), legal_masks, self.random)


class TierPolicyAgent:
    """Casual and Skilled: a policy network at ``temperature``, mixed with a persona at ``persona_weight``."""

    def __init__(
        self,
        weights: MlpWeights,
        temperature: float = 1.0,
        persona: Persona | None = None,
        persona_weight: float = 0.0,
        seed: int = 0,
        name: str = "policy",
    ):
        if not temperature > 0:
            raise ValueError("temperature must be > 0")
        if not 0 <= persona_weight <= 1:
            raise ValueError("persona_weight must be in [0, 1]")
        if persona_weight > 0 and persona is None:
            raise ValueError("A persona weight needs a persona")
        self.weights = weights
        self.observation_version = weights.observation_version
        self.temperature = temperature
        self.persona = persona
        self.persona_weight = persona_weight
        self.name = name
        self.random = np.random.default_rng(seed)

    @classmethod
    def from_checkpoint(cls, checkpoint: Path, **kwargs) -> "TierPolicyAgent":
        from .mlp_format import decode_gmlp, encode_gmlp

        payload = torch.load(checkpoint, map_location="cpu", weights_only=False)
        model = ActorCritic.from_config(payload["config"])
        model.load_state_dict(payload["model_state"])
        return cls(decode_gmlp(encode_gmlp(model)), **kwargs)

    def play_header(self) -> dict:
        header: dict = {"temperature": self.temperature}
        if self.persona_weight > 0 and self.persona is not None:
            header["persona"] = self.persona.to_json()
            header["personaWeight"] = self.persona_weight
        return header

    def reseed(self, seed: int) -> None:
        self.random = np.random.default_rng(seed)

    def action_probabilities(self, observations, legal_masks, state, players) -> np.ndarray:
        del players
        logits = self.weights.forward(observations)[0]
        result = policy_probabilities(logits, legal_masks, self.temperature)
        if self.persona_weight > 0 and self.persona is not None:
            mix = persona_probabilities(self.persona, legal_masks, state.current_prize, state.carried_pot)
            result = (1 - self.persona_weight) * result + self.persona_weight * mix
        return result

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        return sample_bids(self.action_probabilities(observations, legal_masks, state, players), legal_masks, self.random)


# --------------------------------------------------------------------------- tier files


def model_from_weights(weights: MlpWeights) -> ActorCritic:
    """Rebuild the PyTorch network a ``.gmlp`` holds (same float32 weights)."""
    header = weights.header
    model = ActorCritic(int(header["hiddenSize"]), int(header["observationSize"]), header["architecture"], int(header["hiddenLayers"]))
    tensors: list[np.ndarray] = []
    for layer in weights.layers:
        tensors += [layer["weight"], layer["bias"]]
        if "gain" in layer:
            tensors += [layer["gain"], layer["shift"]]
    tensors += [weights.policy[0], weights.policy[1], weights.value[0], weights.value[1].reshape(1)]
    parameters = list(model.parameters())
    if len(parameters) != len(tensors):
        raise ValueError("The weight file does not match the network layout")
    with torch.no_grad():
        for parameter, tensor in zip(parameters, tensors):
            parameter.copy_(torch.as_tensor(np.asarray(tensor, dtype=np.float32)).reshape(parameter.shape))
    return model.eval()


def write_persona(persona: Persona, path: Path) -> None:
    payload = {"format": PERSONA_FORMAT, "formatVersion": PERSONA_FORMAT_VERSION, "persona": persona.to_json()}
    # Bytes, not text: the manifest hashes this file, so it must not get Windows line endings.
    path.write_bytes((json.dumps(payload, indent=2) + "\n").encode("utf-8"))


def read_persona(path: Path) -> Persona:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if payload.get("format") != PERSONA_FORMAT or payload.get("formatVersion") != PERSONA_FORMAT_VERSION:
        raise ValueError(f"{path} is not a version {PERSONA_FORMAT_VERSION} persona file")
    return Persona.from_json(payload["persona"])


def load_tier(path: Path, seed: int = 0, name: str | None = None, expert_class=None):
    """The engine a browser tier file describes: a persona, a policy (with its play settings), or the Expert.

    ``expert_class`` replaces ``ExploitingSearchAgent`` for an Expert file (Echo, plan 6.11, uses its subclass).
    """
    path = Path(path)
    name = name or path.stem
    if path.suffix == ".json":
        return PersonaAgent(read_persona(path), seed, name)
    weights = read_gmlp(path)
    search = weights.header.get("search")
    if search is not None:
        from .exploit import ExploitingSearchAgent, OpponentModel
        from .search import ValueSearchAgent

        model = model_from_weights(weights)
        endgame = int(search.get("endgame", {}).get("cards", 0))
        exploit = search.get("exploit")
        if exploit is None:
            return ValueSearchAgent(model, search["reward"], torch.device("cpu"), seed, name, endgame_cards=endgame)
        return (expert_class or ExploitingSearchAgent)(
            model,
            search["reward"],
            torch.device("cpu"),
            seed,
            name,
            endgame_cards=endgame,
            exploitation=float(exploit["exploitation"]),
            opponent_model=OpponentModel([hypothesis_from_json(h) for h in exploit["hypotheses"]], float(exploit["lapse"])),
            safety=None if exploit.get("safety") is None else float(exploit["safety"]),
            levels=tuple(float(level) for level in exploit["levels"]),
        )
    play = weights.header.get("play", {})
    persona = Persona.from_json(play["persona"]) if "persona" in play else None
    return TierPolicyAgent(weights, float(play.get("temperature", 1.0)), persona, float(play.get("personaWeight", 0.0)), seed, name)


def tier_settings(agent) -> dict:
    """A short description of a tier agent's settings, for reports."""
    if isinstance(agent, PersonaAgent):
        return {"engine": "persona", **asdict(agent.persona)}
    if isinstance(agent, TierPolicyAgent):
        return {"engine": "policy", **agent.play_header()}
    return {"engine": "search", "exploitation": getattr(agent, "exploitation", 0.0), "safety": getattr(agent, "safety", None)}


# --------------------------------------------------------------------------- export

TIER_ORDER = ("beginner", "casual", "skilled", "expert")


def hypothesis_json(hypothesis) -> dict:
    return {
        "kind": hypothesis.kind,
        "prior": hypothesis.prior,
        "prizeWeight": hypothesis.prize_weight,
        "carryWeight": hypothesis.carry_weight,
        "offset": hypothesis.offset,
        "noise": hypothesis.noise,
    }


def hypothesis_from_json(data: dict):
    from .exploit import Hypothesis

    return Hypothesis(data["kind"], float(data["prior"]), float(data["prizeWeight"]), float(data["carryWeight"]), float(data["offset"]), float(data["noise"]))


def expert_header(agent, deck_size: int = 13, ties: str = "carry") -> dict:
    """The ``search`` header of an Expert model for ``deck_size``-card deals under the ``ties`` rule: the
    search settings, the exploitation settings, and round 1 (the opening strategies, values and payoff
    matrices) precomputed. Only a "discard" header names its rule, so standard files are unchanged."""
    from .search import ENDGAME_TIEBREAK, opening_positions

    if agent.open_order:
        # Open hand (plan 6.7): round 1 depends on the whole prize order, so nothing is precomputed
        # and the browser searches round 1 like any other (13 x 13 children, no reveals to average).
        header = {"reward": agent.reward, "deckSize": deck_size, **({"ties": ties} if ties != "carry" else {}), "prizeOrder": "open", "openings": []}
        header["exploit"] = expert_exploit_header(agent)
        if agent.endgame_cards:
            header["endgame"] = {"cards": agent.endgame_cards, "tiebreak": ENDGAME_TIEBREAK}
        return header
    observations, masks, state = opening_positions(deck_size, agent.observation_version, ties)
    cards, matrices = agent.payoff_matrices(observations, state, np.zeros(deck_size, dtype=np.int64))
    if not np.array_equal(cards, np.tile(np.arange(1, deck_size + 1), (deck_size, 1))):
        raise RuntimeError("Unexpected opening hands")
    from .solver import solve_matrix_game

    openings, values = [], []
    for matrix in matrices:
        value, row, _ = solve_matrix_game(matrix)
        openings.append([float(p) for p in row])
        values.append(float(value))
    header = {
        "reward": agent.reward,
        "deckSize": deck_size,
        **({"ties": ties} if ties != "carry" else {}),
        "openings": openings,
        "openingValues": values,
        "openingMatrices": [[[float(x) for x in row] for row in matrix] for matrix in matrices],
        "exploit": expert_exploit_header(agent),
    }
    if agent.endgame_cards:
        header["endgame"] = {"cards": agent.endgame_cards, "tiebreak": ENDGAME_TIEBREAK}
    return header


def expert_exploit_header(agent) -> dict:
    return {
        "exploitation": agent.exploitation,
        "safety": agent.safety,
        "levels": list(agent.levels),
        "lapse": agent.opponent_model.lapse,
        "hypotheses": [hypothesis_json(h) for h in agent.opponent_model.hypotheses],
    }


def export_tiers(config_path: Path, output_dir: Path, version: str = "v2") -> Path:
    """Write the four browser tiers a config describes, plus ``manifest.json``.

    The config (JSON) maps each tier to ``{"engine": "persona", "persona": {...}}``,
    ``{"engine": "policy", "checkpoint": ..., "temperature": T, "persona": {...}, "personaWeight": m}``
    or ``{"engine": "exploit", "checkpoint": ..., "exploitation": p, "safety": s, "endgameCards": 5}``.
    Every file is read back with ``load_tier`` and checked against the agent it came from.

    A quick game's config (plan 6.7) adds ``"deckSize"`` (9 or 7) and ``"version"`` (the file name
    suffix). Its Expert checkpoint must have been trained on that deck; policy networks exist only for
    13 cards. Its manifest says ``"deckSize"``; the full game's manifest leaves it out.

    A config for the "ties discard" rule (plan 6.7) adds ``"ties": "discard"``. Its Expert checkpoint
    must have been trained under that rule, and its manifest and Expert header say ``"ties"``.

    An open-hand config (plan 6.7) adds ``"prizeOrder": "open"``. Its Expert checkpoint must be an
    open-hand (v3) value network; personas and policies don't read the order. Its manifest and
    Expert header say ``"prizeOrder"``.
    """
    from datetime import datetime, timezone

    from .exploit import ExploitingSearchAgent
    from .export import _export_checkpoint, _sha256
    from .environment import OBSERVATION_SIZES, check_order, check_ties
    from .search import checkpoint_deck_size, checkpoint_order, checkpoint_ties

    config = json.loads(Path(config_path).read_text(encoding="utf-8"))
    deck_size = int(config.get("deckSize", 13))
    if not 2 <= deck_size <= 13:
        raise ValueError("deckSize must be between 2 and 13")
    version = str(config.get("version", version))
    ties = check_ties(str(config.get("ties", "carry")))
    order = check_order(str(config.get("prizeOrder", "hidden")))
    deck_suffix = ("" if deck_size == 13 else f"-deck{deck_size}") + ("" if ties == "carry" else f"-{ties}") + ("" if order == "hidden" else f"-{order}")
    output_dir.mkdir(parents=True, exist_ok=True)
    entries = []
    for difficulty in TIER_ORDER:
        tier = config["tiers"][difficulty]
        engine = tier["engine"]
        settings: dict = {}
        if engine == "persona":
            file = output_dir / f"{difficulty}-{version}.json"
            persona = Persona.from_json(tier["persona"])
            write_persona(persona, file)
            observation_version, parity, source = 2, 0.0, "persona"
            settings = persona.to_json()
        elif engine == "policy":
            if deck_size != 13:
                raise ValueError("Policy tiers exist only for the 13-card game")
            file = output_dir / f"{difficulty}-{version}.gmlp"
            persona = Persona.from_json(tier["persona"]) if "persona" in tier else None
            agent = TierPolicyAgent.from_checkpoint(
                Path(tier["checkpoint"]), temperature=float(tier.get("temperature", 1.0)), persona=persona, persona_weight=float(tier.get("personaWeight", 0.0))
            )
            settings = agent.play_header()
            parity, _, observation_version = _export_checkpoint(Path(tier["checkpoint"]), file, play=settings)
            source = Path(tier["checkpoint"]).stem
        elif engine == "exploit":
            trained = checkpoint_deck_size(Path(tier["checkpoint"]))
            if trained != deck_size:
                raise ValueError(f"{tier['checkpoint']} was trained on {trained} cards, not {deck_size}")
            trained_ties = checkpoint_ties(Path(tier["checkpoint"]))
            if trained_ties != ties:
                raise ValueError(f"{tier['checkpoint']} was trained with ties {trained_ties}, not {ties}")
            trained_order = checkpoint_order(Path(tier["checkpoint"]))
            if trained_order != order:
                raise ValueError(f"{tier['checkpoint']} was trained for a {trained_order} prize order, not {order}")
            file = output_dir / f"{difficulty}-{version}.gmlp"
            agent = ExploitingSearchAgent.from_checkpoint(
                Path(tier["checkpoint"]),
                torch.device("cpu"),
                endgame_cards=int(tier.get("endgameCards", 5)),
                exploitation=float(tier["exploitation"]),
                safety=None if tier.get("safety") is None else float(tier["safety"]),
            )
            parity, _, observation_version = _export_checkpoint(Path(tier["checkpoint"]), file, search=expert_header(agent, deck_size, ties))
            source = Path(tier["checkpoint"]).stem
            settings = {"exploitation": agent.exploitation, "safety": agent.safety, "endgameCards": agent.endgame_cards}
        else:
            raise ValueError(f"Unknown tier engine '{engine}' for {difficulty}")
        entries.append(
            {
                "difficulty": difficulty,
                "label": difficulty.title(),
                "engine": engine,
                "file": file.name,
                "observationSize": OBSERVATION_SIZES[observation_version],
                "observationVersion": observation_version,
                "sha256": _sha256(file),
                "modelVersion": f"2.0.0-{difficulty}{deck_suffix}",
                "trainingRun": source,
                "settings": settings,
                "metrics": {"parityMaxDifference": parity},
            }
        )
    manifest = {
        "schemaVersion": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "actionSize": 13,
        **({"deckSize": deck_size} if deck_size != 13 else {}),
        **({"ties": ties} if ties != "carry" else {}),
        **({"prizeOrder": order} if order != "hidden" else {}),
        "tierConfig": Path(config_path).as_posix(),
        "models": entries,
    }
    path = output_dir / "manifest.json"
    path.write_bytes((json.dumps(manifest, indent=2) + "\n").encode("utf-8"))
    return path
