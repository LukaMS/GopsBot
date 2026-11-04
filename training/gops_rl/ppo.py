from __future__ import annotations

import copy
import json
import random
import subprocess
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Sequence

import numpy as np
import torch
import yaml

from .environment import observation_size
from .model import ARCHITECTURES, ActorCritic
from .opponents import ModelOpponent, OpponentGroup, OpponentPool, PFSPTracker
from .vector_env import REWARD_KINDS, VectorGOPSEnvironment, deal_seeds


@dataclass(frozen=True)
class PPOConfig:
    seed: int = 20261019
    deck_size: int = 13
    hidden_size: int = 128
    # Network and input: observation_version 1 (56 features) or 2 (60); architecture "tanh"
    # (the v1 net) or "relu-layernorm"; hidden_layers of hidden_size units each. v2 edged out v1
    # (0.54 head to head) in the plan 1.5 A/B; relu-layernorm 256x3 was inconclusive at 51k games.
    observation_version: int = 2
    architecture: str = "tanh"
    hidden_layers: int = 2
    updates: int = 80
    episodes_per_update: int = 128
    ppo_epochs: int = 4
    minibatch_size: int = 512
    learning_rate: float = 3e-4
    # Linear schedules from the start value at update 1 towards these values at the last update.
    # final_learning_rate None keeps the learning rate constant: decaying it to 0 cost ~100 Elo in the
    # 51k-game A/B of plan 1.4, so only enable it for long runs after an A/B.
    final_learning_rate: float | None = None
    clip_ratio: float = 0.2
    value_coefficient: float = 0.5
    entropy_coefficient: float = 0.02
    final_entropy_coefficient: float = 0.002
    max_grad_norm: float = 0.5
    # Generalized advantage estimation. gae_lambda = 1 gives the plain final-reward advantage (R - V).
    gamma: float = 1.0
    gae_lambda: float = 0.95
    snapshot_interval: int = 5
    tier_updates: tuple[int, ...] = (5, 15, 35, 80)
    # Final reward: "win_loss" (+1/0/-1), "margin" (score margin / maximum score) or "mixed" (win_loss + 0.1 * margin).
    reward: str = "mixed"
    # Opponent league. Each rollout plays self_play_fraction of its games against the current policy,
    # heuristic_fraction against heuristic_opponents (split evenly), and the rest against archived
    # snapshots chosen by PFSP (snapshots_per_update draws, weight (1 - learner score rate) ** pfsp_exponent).
    # Until the first snapshot exists, the snapshot share is played as self-play.
    self_play_fraction: float = 0.5
    heuristic_fraction: float = 0.175
    heuristic_opponents: tuple[str, ...] = ("match-prize", "noisy-match", "pot-aware")
    snapshots_per_update: int = 4
    pfsp_exponent: float = 2.0
    # Magnet regularization (magnetic mirror descent / R-NaD style). The loss adds
    # magnet_coefficient * KL(policy || magnet), computed exactly over the legal bids at every
    # sampled position. magnet_interval 0 keeps a fixed uniform magnet (which converges towards an
    # entropy-regularized equilibrium); K > 0 replaces the magnet with the current policy every K
    # updates, so the fixed point moves step by step towards the real equilibrium. 0 disables it.
    # Plan 1.8 found neither variant fixes PPO's exploitability on 5 cards (a uniform magnet acts like
    # the entropy bonus; moving magnets drift back to near-pure play), so it is off by default.
    magnet_coefficient: float = 0.0
    magnet_interval: int = 0

    def __post_init__(self) -> None:
        if self.reward not in REWARD_KINDS:
            raise ValueError(f"reward must be one of {', '.join(REWARD_KINDS)}, got '{self.reward}'")
        if not (0 <= self.self_play_fraction <= 1 and 0 <= self.heuristic_fraction <= 1):
            raise ValueError("self_play_fraction and heuristic_fraction must be between 0 and 1")
        if self.self_play_fraction + self.heuristic_fraction > 1 + 1e-9:
            raise ValueError("self_play_fraction + heuristic_fraction must not exceed 1")
        observation_size(self.observation_version)
        if self.architecture not in ARCHITECTURES:
            raise ValueError(f"architecture must be one of {', '.join(ARCHITECTURES)}")
        if not (0 <= self.gamma <= 1 and 0 <= self.gae_lambda <= 1):
            raise ValueError("gamma and gae_lambda must be between 0 and 1")
        if self.magnet_coefficient < 0 or self.magnet_interval < 0:
            raise ValueError("magnet_coefficient and magnet_interval must not be negative")

    @classmethod
    def from_yaml(cls, path: Path) -> "PPOConfig":
        with path.open("r", encoding="utf-8") as handle:
            values = yaml.safe_load(handle)
        values["tier_updates"] = tuple(values.get("tier_updates", cls.tier_updates))
        values["heuristic_opponents"] = tuple(values.get("heuristic_opponents", cls.heuristic_opponents))
        if "historical_opponent_probability" in values:
            raise ValueError(
                "historical_opponent_probability was replaced by the opponent league in plan 1.3: "
                "use self_play_fraction, heuristic_fraction and snapshots_per_update"
            )
        return cls(**values)


@dataclass
class Rollout:
    observations: torch.Tensor
    legal_masks: torch.Tensor
    actions: torch.Tensor
    old_log_probabilities: torch.Tensor
    returns: torch.Tensor
    old_values: torch.Tensor
    # GAE advantages (unnormalized), same layout as returns. None means returns - old_values.
    advantages: torch.Tensor | None = None
    # Reward-independent progress signals: learner score rate (win = 1, draw = 0.5) and mean point margin.
    score_rate: float = 0.5
    mean_margin: float = 0.0
    # Learner score rate and game count against each opponent group, keyed by group name.
    opponent_results: dict[str, tuple[float, int]] = field(default_factory=dict)


def resolve_device(requested: str) -> torch.device:
    if requested == "auto":
        return torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if requested == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA was requested but is not available")
    return torch.device(requested)


def set_global_seed(seed: int) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)
    torch.use_deterministic_algorithms(True, warn_only=True)


def _git_revision() -> str:
    try:
        return subprocess.check_output(["git", "rev-parse", "HEAD"], text=True, stderr=subprocess.DEVNULL).strip()
    except (OSError, subprocess.CalledProcessError):
        return "uncommitted"


def collect_rollout(
    model: ActorCritic,
    opponents: ActorCritic | Sequence[OpponentGroup],
    config: PPOConfig,
    device: torch.device,
    random_generator: np.random.Generator,
) -> Rollout:
    """Play one batch of games, each group against its own opponent, and record the learner's side.

    ``opponents`` is a list of groups (see ``OpponentPool.plan``) or a single model that plays
    every game.
    """
    if isinstance(opponents, ActorCritic):
        opponents.eval()
        opponents = [OpponentGroup("opponent", ModelOpponent(opponents, device, "opponent"), config.episodes_per_update)]
    groups = list(opponents)
    environments: list[VectorGOPSEnvironment] = []
    learner_seats: list[np.ndarray] = []
    for group in groups:
        learner_seats.append(random_generator.integers(0, 2, size=group.games))
        environment = VectorGOPSEnvironment(config.deck_size)
        environment.reset(deal_seeds(random_generator, group.games))
        environments.append(environment)
    pairs = list(zip(environments, learner_seats, strict=True))
    learner_version = model.observation_version
    offsets = np.cumsum([0] + [group.games for group in groups])

    observations_by_step: list[torch.Tensor] = []
    masks_by_step: list[torch.Tensor] = []
    actions_by_step: list[torch.Tensor] = []
    log_probabilities_by_step: list[torch.Tensor] = []
    values_by_step: list[torch.Tensor] = []

    model.eval()
    for _ in range(config.deck_size):
        # One learner forward pass over every group; each opponent then answers its own games.
        observation_tensor = torch.as_tensor(
            np.concatenate([env.observe(seats, learner_version) for env, seats in pairs]), device=device
        )
        mask_tensor = torch.as_tensor(np.concatenate([env.legal_mask(seats) for env, seats in pairs]), device=device)
        with torch.no_grad():
            distribution, values = model.distribution(observation_tensor, mask_tensor)
            actions = distribution.sample()
            log_probabilities = distribution.log_prob(actions)
        learner_bids = actions.cpu().numpy() + 1

        for index, (group, (environment, seats)) in enumerate(zip(groups, pairs, strict=True)):
            opponent_seats = 1 - seats
            opponent_bids = np.asarray(
                group.agent.choose_batch(
                    environment.observe(opponent_seats, int(getattr(group.agent, "observation_version", 1))),
                    environment.legal_mask(opponent_seats),
                    environment.view(),
                    opponent_seats,
                )
            )
            own_bids = learner_bids[offsets[index] : offsets[index + 1]]
            learner_first = seats == 0
            environment.step(np.where(learner_first, own_bids, opponent_bids), np.where(learner_first, opponent_bids, own_bids))

        observations_by_step.append(observation_tensor.cpu())
        masks_by_step.append(mask_tensor.cpu())
        actions_by_step.append(actions.cpu())
        log_probabilities_by_step.append(log_probabilities.cpu())
        values_by_step.append(values.cpu())

    rewards = np.concatenate([env.reward(seats, config.reward) for env, seats in pairs])
    margins = [env.reward(seats, "margin") * env.maximum_score for env, seats in pairs]
    all_margins = np.concatenate(margins)
    step_values = torch.stack(values_by_step)
    advantages, returns = generalized_advantages(
        step_values, torch.as_tensor(rewards, dtype=torch.float32), config.gamma, config.gae_lambda
    )
    return Rollout(
        observations=torch.stack(observations_by_step).reshape(-1, model.observation_size),
        legal_masks=torch.stack(masks_by_step).reshape(-1, 13),
        actions=torch.stack(actions_by_step).reshape(-1),
        old_log_probabilities=torch.stack(log_probabilities_by_step).reshape(-1),
        returns=returns.reshape(-1),
        old_values=step_values.reshape(-1),
        advantages=advantages.reshape(-1),
        score_rate=_score_rate(all_margins),
        mean_margin=float(np.mean(all_margins)),
        opponent_results={
            group.name: (_score_rate(group_margins), group.games) for group, group_margins in zip(groups, margins, strict=True)
        },
    )


def linear_schedule(start: float, end: float, update: int, updates: int) -> float:
    """``start`` at update 1, moving linearly to ``end`` (reached one step after the last update)."""
    progress = min(1.0, max(0.0, (update - 1) / max(1, updates)))
    return start + (end - start) * progress


def generalized_advantages(
    values: torch.Tensor, final_rewards: torch.Tensor, gamma: float, gae_lambda: float
) -> tuple[torch.Tensor, torch.Tensor]:
    """GAE for games whose only reward arrives after the last step.

    ``values`` is (steps, games); ``final_rewards`` is (games,). Returns (advantages, returns), both
    (steps, games), where returns = advantages + values are the TD(lambda) value targets.
    """
    steps = values.shape[0]
    advantages = torch.zeros_like(values)
    running = torch.zeros_like(final_rewards)
    for step in reversed(range(steps)):
        if step == steps - 1:
            delta = final_rewards - values[step]
        else:
            delta = gamma * values[step + 1] - values[step]
        running = delta + gamma * gae_lambda * running
        advantages[step] = running
    return advantages, advantages + values


def _score_rate(margins: np.ndarray) -> float:
    return float(np.mean((np.sign(margins) + 1) / 2))


def ppo_update(
    model: ActorCritic,
    optimizer: torch.optim.Optimizer,
    rollout: Rollout,
    config: PPOConfig,
    device: torch.device,
    entropy_coefficient: float | None = None,
    magnet: ActorCritic | None = None,
) -> dict[str, Any]:
    """One PPO update. With ``config.magnet_coefficient`` > 0 the loss also pulls the policy towards
    ``magnet`` (a uniform distribution over the legal bids when ``magnet`` is None)."""
    model.train()
    if entropy_coefficient is None:
        entropy_coefficient = config.entropy_coefficient
    advantages = rollout.advantages if rollout.advantages is not None else rollout.returns - rollout.old_values
    advantages = (advantages - advantages.mean()) / (advantages.std() + 1e-8)
    sample_count = rollout.actions.shape[0]
    latest: dict[str, Any] = {}
    magnet_log_probabilities = None
    if config.magnet_coefficient > 0:
        magnet_log_probabilities = _magnet_log_probabilities(magnet, rollout, device)

    for _ in range(config.ppo_epochs):
        permutation = torch.randperm(sample_count)
        for start in range(0, sample_count, config.minibatch_size):
            indices = permutation[start : start + config.minibatch_size]
            observations = rollout.observations[indices].to(device)
            masks = rollout.legal_masks[indices].to(device)
            actions = rollout.actions[indices].to(device)
            old_log_probabilities = rollout.old_log_probabilities[indices].to(device)
            batch_returns = rollout.returns[indices].to(device)
            batch_advantages = advantages[indices].to(device)

            distribution, values = model.distribution(observations, masks)
            log_probabilities = distribution.log_prob(actions)
            ratio = (log_probabilities - old_log_probabilities).exp()
            unclipped = ratio * batch_advantages
            clipped = torch.clamp(ratio, 1 - config.clip_ratio, 1 + config.clip_ratio) * batch_advantages
            policy_loss = -torch.min(unclipped, clipped).mean()
            value_loss = torch.nn.functional.mse_loss(values, batch_returns)
            entropy = distribution.entropy().mean()
            loss = policy_loss + config.value_coefficient * value_loss - entropy_coefficient * entropy
            magnet_kl = torch.zeros((), device=device)
            if magnet_log_probabilities is not None:
                # Illegal bids have probability 0 under both, so their (finite) log-ratio adds nothing.
                log_ratio = distribution.logits - magnet_log_probabilities[indices].to(device)
                magnet_kl = (distribution.probs * log_ratio).sum(dim=1).mean()
                loss = loss + config.magnet_coefficient * magnet_kl

            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), config.max_grad_norm)
            optimizer.step()
            latest = {
                "loss": float(loss.detach().cpu()),
                "policyLoss": float(policy_loss.detach().cpu()),
                "valueLoss": float(value_loss.detach().cpu()),
                "entropy": float(entropy.detach().cpu()),
                "entropyCoefficient": entropy_coefficient,
                "magnetKL": float(magnet_kl.detach().cpu()),
                "learningRate": float(optimizer.param_groups[0]["lr"]),
                "meanReturn": float(rollout.returns.mean()),
                "scoreRate": rollout.score_rate,
                "meanMargin": rollout.mean_margin,
                "opponents": {
                    name: {"scoreRate": rate, "games": games} for name, (rate, games) in rollout.opponent_results.items()
                },
            }
    return latest


def _magnet_log_probabilities(magnet: ActorCritic | None, rollout: Rollout, device: torch.device) -> torch.Tensor:
    """Normalized magnet log-probabilities for every sample (illegal bids get a large negative value)."""
    masks = rollout.legal_masks
    if magnet is None:
        legal = masks > 0
        uniform = -torch.log(legal.sum(dim=1, keepdim=True).float())
        return torch.where(legal, uniform.expand_as(masks), torch.full_like(masks, -1e9))
    magnet.eval()
    with torch.no_grad():
        parts = []
        for start in range(0, masks.shape[0], 8192):
            distribution, _ = magnet.distribution(rollout.observations[start : start + 8192].to(device), masks[start : start + 8192].to(device))
            parts.append(distribution.logits.cpu())
    return torch.cat(parts)


def save_checkpoint(
    path: Path,
    model: ActorCritic,
    optimizer: torch.optim.Optimizer,
    update: int,
    config: PPOConfig,
    metrics: dict[str, Any],
    magnet: ActorCritic | None = None,
) -> None:
    payload = {
        "model_state": model.state_dict(),
        "optimizer_state": optimizer.state_dict(),
        "update": update,
        "config": asdict(config),
        "metrics": metrics,
    }
    if magnet is not None:
        payload["magnet_state"] = magnet.state_dict()
    torch.save(payload, path)


def train(config_path: Path, run_dir: Path, requested_device: str = "auto", resume: Path | None = None) -> Path:
    config = PPOConfig.from_yaml(config_path)
    device = resolve_device(requested_device)
    set_global_seed(config.seed)
    random_generator = np.random.default_rng(config.seed)
    run_dir.mkdir(parents=True, exist_ok=True)
    checkpoints_dir = run_dir / "checkpoints"
    checkpoints_dir.mkdir(exist_ok=True)

    model = ActorCritic(
        config.hidden_size, observation_size(config.observation_version), config.architecture, config.hidden_layers
    ).to(device)
    optimizer = torch.optim.Adam(model.parameters(), lr=config.learning_rate)
    starting_update = 0
    if resume:
        payload = torch.load(resume, map_location=device, weights_only=False)
        model.load_state_dict(payload["model_state"])
        optimizer.load_state_dict(payload["optimizer_state"])
        starting_update = int(payload["update"])
    magnet: ActorCritic | None = None
    if config.magnet_coefficient > 0 and config.magnet_interval > 0:
        magnet = copy.deepcopy(model)
        if resume and "magnet_state" in payload:
            magnet.load_state_dict(payload["magnet_state"])

    metadata: dict[str, Any] = {
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "device": str(device),
        "torchVersion": torch.__version__,
        "numpyVersion": np.__version__,
        "gitRevision": _git_revision(),
        "config": asdict(config),
    }
    (run_dir / "run.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    metrics_path = run_dir / "metrics.jsonl"
    pool = OpponentPool(
        hidden_size=config.hidden_size,
        device=device,
        self_play_fraction=config.self_play_fraction,
        heuristic_fraction=config.heuristic_fraction,
        heuristic_names=config.heuristic_opponents,
        snapshots_per_update=config.snapshots_per_update,
        tracker=PFSPTracker(exponent=config.pfsp_exponent, path=run_dir / "pfsp.json"),
        seed=config.seed,
    )
    for snapshot in sorted(checkpoints_dir.glob("checkpoint-*.pt")):
        pool.add_snapshot(snapshot)

    for update in range(starting_update + 1, config.updates + 1):
        groups = pool.plan(model, config.episodes_per_update, random_generator)
        rollout = collect_rollout(model, groups, config, device, random_generator)
        pool.record(rollout.opponent_results)
        # Schedules depend only on the update number, so a resumed run continues them exactly.
        for group in optimizer.param_groups:
            final_rate = config.learning_rate if config.final_learning_rate is None else config.final_learning_rate
            group["lr"] = linear_schedule(config.learning_rate, final_rate, update, config.updates)
        entropy_coefficient = linear_schedule(
            config.entropy_coefficient, config.final_entropy_coefficient, update, config.updates
        )
        metrics = ppo_update(model, optimizer, rollout, config, device, entropy_coefficient, magnet)
        metrics["update"] = update
        if magnet is not None and update % config.magnet_interval == 0:
            magnet.load_state_dict(model.state_dict())
        with metrics_path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(metrics) + "\n")

        should_snapshot = update % config.snapshot_interval == 0 or update in config.tier_updates or update == config.updates
        if should_snapshot:
            checkpoint = checkpoints_dir / f"checkpoint-{update:04d}.pt"
            save_checkpoint(checkpoint, model, optimizer, update, config, metrics, magnet)
            pool.add_snapshot(checkpoint)

        if update == 1 or update % 5 == 0 or update == config.updates:
            print(
                f"update={update:04d} return={metrics['meanReturn']:+.3f} score={metrics['scoreRate']:.3f} "
                f"entropy={metrics['entropy']:.3f} loss={metrics['loss']:.3f} "
                + " ".join(
                    f"{name.split(':')[-1]}={result['scoreRate']:.2f}"
                    for name, result in metrics["opponents"].items()
                    if not name.startswith("snapshot:")
                ),
                flush=True,
            )

    return run_dir

