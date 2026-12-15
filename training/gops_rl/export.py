from __future__ import annotations

import hashlib
import json
import shutil
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import torch

from .environment import observation_size
from .mlp_format import read_gmlp, write_gmlp
from .model import ActorCritic


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _export_checkpoint(checkpoint: Path, output: Path, search: dict | None = None, play: dict | None = None) -> tuple[float, int, int]:
    """Write one checkpoint as a ``.gmlp`` file; returns (parity error, update, observation version).

    ``search`` is the optional search header of a value network and ``play`` the sampling settings of
    a policy tier (see ``mlp_format.encode_gmlp``).

    The parity check reads the file back with the same arithmetic the browser uses and compares
    logits and values with PyTorch on a spread of observations.
    """
    payload = torch.load(checkpoint, map_location="cpu", weights_only=False)
    model = ActorCritic.from_config(payload["config"])
    model.load_state_dict(payload["model_state"])
    model.eval()
    write_gmlp(model, output, search, play)
    generator = torch.Generator().manual_seed(0)
    sample = torch.cat([
        torch.linspace(0, 1, model.observation_size, dtype=torch.float32).unsqueeze(0),
        torch.rand(63, model.observation_size, generator=generator),
    ])
    with torch.no_grad():
        torch_logits, torch_value = model(sample)
    mlp_logits, mlp_value = read_gmlp(output).forward(sample.numpy())
    maximum_difference = max(
        float(np.max(np.abs(torch_logits.numpy() - mlp_logits))),
        float(np.max(np.abs(torch_value.numpy() - mlp_value))),
    )
    # Relative above 1: logits reach about 45, where one float32 step is 3.8e-6, and the sum order of
    # a matrix product differs between BLAS builds (CI's runner was 4 steps off, this machine 2).
    # A wrong export is off by orders of magnitude more.
    scaled_difference = max(
        float(np.max(np.abs(torch_logits.numpy() - mlp_logits) / np.maximum(1.0, np.abs(torch_logits.numpy())))),
        float(np.max(np.abs(torch_value.numpy() - mlp_value) / np.maximum(1.0, np.abs(torch_value.numpy())))),
    )
    if scaled_difference > 1e-5:
        output.unlink(missing_ok=True)
        raise RuntimeError(f"Weight-file parity failed for {checkpoint.name}: {maximum_difference}")
    return maximum_difference, int(payload["update"]), model.observation_version


def export_release(run_dir: Path, output_dir: Path, allow_uncalibrated: bool = False) -> Path:
    evaluation_path = run_dir / "evaluation.json"
    if not evaluation_path.exists():
        raise RuntimeError("Run evaluation before exporting release models")
    evaluation = json.loads(evaluation_path.read_text(encoding="utf-8"))
    if not evaluation["calibrated"] and not allow_uncalibrated:
        raise RuntimeError("The selected tiers do not satisfy the required 75-Elo separation")

    output_dir.mkdir(parents=True, exist_ok=True)
    entries = []
    for difficulty in ("beginner", "casual", "skilled", "expert"):
        report = evaluation["tiers"][difficulty]
        checkpoint = run_dir / "checkpoints" / report["checkpoint"]
        model_name = f"{difficulty}-v1.gmlp"
        model_path = output_dir / model_name
        parity_difference, update, version = _export_checkpoint(checkpoint, model_path)
        entries.append({
            "difficulty": difficulty,
            "label": difficulty.title(),
            "file": model_name,
            "observationSize": observation_size(version),
            "sha256": _sha256(model_path),
            "modelVersion": f"1.0.0-u{update}",
            "trainingRun": run_dir.name,
            "observationVersion": version,
            "metrics": {
                "arenaElo": report["arenaElo"],
                "baselineWinRate": report["baselineWinRate"],
                "games": report["games"],
                "parityMaxDifference": parity_difference,
            },
        })
    manifest = {
        "schemaVersion": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "actionSize": 13,
        "calibrated": evaluation["calibrated"],
        "models": entries,
    }
    manifest_path = output_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    shutil.copy2(evaluation_path, output_dir / "evaluation.json")
    return manifest_path

