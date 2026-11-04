from __future__ import annotations

from typing import Any

import torch
from torch import nn

from .environment import observation_size, observation_version_for_size

OBSERVATION_SIZE = 56
ACTION_SIZE = 13
ARCHITECTURES = ("tanh", "relu-layernorm")


class ActorCritic(nn.Module):
    """Shared-trunk policy/value MLP.

    ``tanh`` (the v1 shipped models) is Linear-Tanh blocks; ``relu-layernorm`` is
    Linear-LayerNorm-ReLU blocks. The default 2-layer tanh net keeps the v1 state-dict layout,
    so old checkpoints still load.
    """

    def __init__(
        self,
        hidden_size: int = 128,
        observation_size: int = OBSERVATION_SIZE,
        architecture: str = "tanh",
        hidden_layers: int = 2,
    ):
        super().__init__()
        if architecture not in ARCHITECTURES:
            raise ValueError(f"Unknown architecture '{architecture}'; expected one of {', '.join(ARCHITECTURES)}")
        if hidden_layers < 1:
            raise ValueError("hidden_layers must be at least 1")
        self.hidden_size = hidden_size
        self.observation_size = observation_size
        self.architecture = architecture
        self.hidden_layers = hidden_layers
        layers: list[nn.Module] = []
        width = observation_size
        for _ in range(hidden_layers):
            layers.append(nn.Linear(width, hidden_size))
            if architecture == "tanh":
                layers.append(nn.Tanh())
            else:
                layers += [nn.LayerNorm(hidden_size), nn.ReLU()]
            width = hidden_size
        self.backbone = nn.Sequential(*layers)
        self.policy_head = nn.Linear(hidden_size, ACTION_SIZE)
        self.value_head = nn.Linear(hidden_size, 1)

    @property
    def observation_version(self) -> int:
        return observation_version_for_size(self.observation_size)

    @classmethod
    def from_config(cls, config: dict[str, Any]) -> "ActorCritic":
        """Build the network a checkpoint's stored config describes (missing keys mean v1)."""
        return cls(
            hidden_size=int(config["hidden_size"]),
            observation_size=observation_size(int(config.get("observation_version", 1))),
            architecture=str(config.get("architecture", "tanh")),
            hidden_layers=int(config.get("hidden_layers", 2)),
        )

    def forward(self, observation: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        features = self.backbone(observation)
        return self.policy_head(features), self.value_head(features).squeeze(-1)

    def distribution(self, observation: torch.Tensor, legal_mask: torch.Tensor) -> tuple[torch.distributions.Categorical, torch.Tensor]:
        logits, value = self(observation)
        masked_logits = logits.masked_fill(legal_mask <= 0, -1e9)
        return torch.distributions.Categorical(logits=masked_logits), value

    @torch.no_grad()
    def choose(self, observation: torch.Tensor, legal_mask: torch.Tensor) -> torch.Tensor:
        distribution, _ = self.distribution(observation, legal_mask)
        return distribution.sample()
