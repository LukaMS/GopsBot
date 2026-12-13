"""The ``.gmlp`` file: a policy/value MLP in a form the browser reads without a runtime.

Layout (all integers little-endian)::

    4 bytes   magic "GMLP"
    4 bytes   uint32 header length H
    H bytes   UTF-8 JSON header, padded with spaces so the weights start 4-byte aligned
    ...       float32 weights

The header carries ``formatVersion``, ``architecture`` (``tanh`` or ``relu-layernorm``),
``observationSize``, ``observationVersion``, ``actionSize``, ``hiddenSize``, ``hiddenLayers`` and
``layerNormEps``, and optionally ``search`` for a value network played by depth-1 search
(``search.export_search_model``), or ``play`` for a policy tier's sampling settings (``tiers.py``). The weights follow in a fixed order, each tensor row-major in PyTorch's layout
(``Linear.weight`` is ``(out, in)``): for every hidden layer its weight and bias (plus the
LayerNorm gain and bias for ``relu-layernorm``), then the policy head, then the value head.
``web/src/bot/mlp.ts`` reads the same layout.
"""

from __future__ import annotations

import json
import struct
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch

from .model import ActorCritic

MAGIC = b"GMLP"
FORMAT_VERSION = 1
LAYER_NORM_EPS = 1e-5


@dataclass(frozen=True)
class MlpWeights:
    header: dict
    layers: list[dict[str, np.ndarray]]  # per hidden layer: weight, bias, and optionally gain/shift
    policy: tuple[np.ndarray, np.ndarray]
    value: tuple[np.ndarray, np.ndarray]

    @property
    def observation_size(self) -> int:
        return int(self.header["observationSize"])

    @property
    def observation_version(self) -> int:
        return int(self.header["observationVersion"])

    def forward(self, observations: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Logits ``(N, 13)`` and values ``(N,)`` in float32, like the browser."""
        features = np.asarray(observations, dtype=np.float32)
        for layer in self.layers:
            features = features @ layer["weight"].T + layer["bias"]
            if self.header["architecture"] == "tanh":
                features = np.tanh(features)
            else:
                mean = features.mean(axis=-1, keepdims=True)
                variance = ((features - mean) ** 2).mean(axis=-1, keepdims=True)
                features = (features - mean) / np.sqrt(variance + np.float32(self.header["layerNormEps"]))
                features = np.maximum(features * layer["gain"] + layer["shift"], 0)
        logits = features @ self.policy[0].T + self.policy[1]
        values = (features @ self.value[0].T + self.value[1])[:, 0]
        return logits.astype(np.float32), values.astype(np.float32)


def _tensors(model: ActorCritic) -> list[np.ndarray]:
    tensors: list[np.ndarray] = []
    for module in model.backbone:
        if isinstance(module, torch.nn.Linear):
            tensors += [module.weight, module.bias]
        elif isinstance(module, torch.nn.LayerNorm):
            if abs(module.eps - LAYER_NORM_EPS) > 1e-12:
                raise ValueError(f"LayerNorm eps {module.eps} is not the {LAYER_NORM_EPS} the browser assumes")
            tensors += [module.weight, module.bias]
    tensors += [model.policy_head.weight, model.policy_head.bias, model.value_head.weight, model.value_head.bias]
    return [tensor.detach().cpu().numpy().astype("<f4") for tensor in tensors]


def encode_gmlp(model: ActorCritic, search: dict | None = None, play: dict | None = None) -> bytes:
    """Encode a model. ``search`` marks a value network for depth-1 search (plan 2.1): the browser
    then plays it with matrix-game search instead of sampling the policy head. It holds the
    ``reward`` the values use and ``openings``, the precomputed round-1 strategy for each prize.
    ``play`` sets how a policy network is sampled (plan 2.3, ``tiers.py``): a ``temperature`` and an
    optional ``persona`` mixed in at ``personaWeight``."""
    header = {
        "formatVersion": FORMAT_VERSION,
        "architecture": model.architecture,
        "observationSize": model.observation_size,
        "observationVersion": model.observation_version,
        "actionSize": 13,
        "hiddenSize": model.hidden_size,
        "hiddenLayers": model.hidden_layers,
        "layerNormEps": LAYER_NORM_EPS,
    }
    if search is not None:
        header["search"] = search
    if play is not None:
        header["play"] = play
    encoded = json.dumps(header, separators=(",", ":")).encode("utf-8")
    encoded += b" " * (-(8 + len(encoded)) % 4)
    body = b"".join(tensor.tobytes() for tensor in _tensors(model))
    return MAGIC + struct.pack("<I", len(encoded)) + encoded + body


def write_gmlp(model: ActorCritic, path: Path, search: dict | None = None, play: dict | None = None) -> None:
    path.write_bytes(encode_gmlp(model, search, play))


def decode_gmlp(data: bytes) -> MlpWeights:
    if data[:4] != MAGIC:
        raise ValueError("Not a GMLP file")
    (header_length,) = struct.unpack("<I", data[4:8])
    header = json.loads(data[8 : 8 + header_length].decode("utf-8"))
    if header["formatVersion"] != FORMAT_VERSION:
        raise ValueError(f"Unsupported GMLP format version {header['formatVersion']}")
    offset = 8 + header_length
    floats = np.frombuffer(data, dtype="<f4", offset=offset).astype(np.float32)
    cursor = 0

    def take(*shape: int) -> np.ndarray:
        nonlocal cursor
        size = int(np.prod(shape))
        if cursor + size > floats.size:
            raise ValueError("GMLP file is truncated")
        out = floats[cursor : cursor + size].reshape(shape)
        cursor += size
        return out

    hidden = int(header["hiddenSize"])
    width = int(header["observationSize"])
    layers = []
    for _ in range(int(header["hiddenLayers"])):
        layer = {"weight": take(hidden, width), "bias": take(hidden)}
        if header["architecture"] == "relu-layernorm":
            layer["gain"] = take(hidden)
            layer["shift"] = take(hidden)
        layers.append(layer)
        width = hidden
    policy = (take(int(header["actionSize"]), hidden), take(int(header["actionSize"])))
    value = (take(1, hidden), take(1))
    if cursor != floats.size:
        raise ValueError("GMLP file has trailing data")
    return MlpWeights(header, layers, policy, value)


def read_gmlp(path: Path) -> MlpWeights:
    return decode_gmlp(path.read_bytes())
