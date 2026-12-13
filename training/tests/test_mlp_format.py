import base64
import json
from pathlib import Path

import numpy as np
import pytest
import torch

from training.gops_rl.contracts import MLP_FIXTURE, mlp_fixture
from training.gops_rl.mlp_format import decode_gmlp, encode_gmlp
from training.gops_rl.model import ActorCritic

ROOT = Path(__file__).parents[2]
FIXTURE = json.loads(MLP_FIXTURE.read_text(encoding="utf-8"))
V1_ONNX = ROOT / "training/releases/v1-onnx"
# The v1 tiers as .gmlp files; the browser shipped them until plan 2.3.
V1_GMLP = ROOT / "training/releases/v1-gmlp"


def test_fixture_is_up_to_date():
    # Regenerate with `python -m training.gops_rl write-fixtures` after an intentional change.
    fresh = mlp_fixture()
    for expected, actual in zip(FIXTURE["cases"], fresh["cases"], strict=True):
        assert expected["file"] == actual["file"]
        np.testing.assert_allclose(expected["logits"], actual["logits"], atol=1e-5)
        np.testing.assert_allclose(expected["values"], actual["values"], atol=1e-5)


@pytest.mark.parametrize("case", FIXTURE["cases"], ids=lambda case: case["name"])
def test_numpy_forward_matches_torch(case):
    weights = decode_gmlp(base64.b64decode(case["file"]))
    logits, values = weights.forward(np.asarray(case["inputs"], dtype=np.float32))
    np.testing.assert_allclose(logits, case["logits"], atol=FIXTURE["tolerance"])
    np.testing.assert_allclose(values, case["values"], atol=FIXTURE["tolerance"])
    assert weights.observation_version == case["observationVersion"]


@pytest.mark.parametrize("architecture", ["tanh", "relu-layernorm"])
def test_round_trip_of_a_fresh_model(architecture):
    torch.manual_seed(0)
    model = ActorCritic(16, 60, architecture, 3).eval()
    weights = decode_gmlp(encode_gmlp(model))
    sample = torch.rand(5, 60)
    with torch.no_grad():
        logits, values = model(sample)
    mine = weights.forward(sample.numpy())
    np.testing.assert_allclose(mine[0], logits.numpy(), atol=1e-5)
    np.testing.assert_allclose(mine[1], values.numpy(), atol=1e-5)


def test_malformed_files_are_rejected():
    data = encode_gmlp(ActorCritic(8, 56, "tanh", 1))
    with pytest.raises(ValueError):
        decode_gmlp(b"NOPE" + data[4:])
    with pytest.raises(ValueError):
        decode_gmlp(data[:-4])
    with pytest.raises(ValueError):
        decode_gmlp(data + b"\0\0\0\0")


@pytest.mark.skipif(not (V1_ONNX / "manifest.json").exists(), reason="v1 ONNX models not present")
def test_v1_gmlp_tiers_match_their_onnx_originals():
    import onnxruntime as ort

    shipped = json.loads((V1_GMLP / "manifest.json").read_text(encoding="utf-8"))
    original = json.loads((V1_ONNX / "manifest.json").read_text(encoding="utf-8"))
    observations = np.random.default_rng(1).uniform(0, 1, size=(256, 56)).astype(np.float32)
    for new, old in zip(shipped["models"], original["models"], strict=True):
        assert new["difficulty"] == old["difficulty"] and new["modelVersion"] == old["modelVersion"]
        session = ort.InferenceSession(str(V1_ONNX / old["file"]), providers=["CPUExecutionProvider"])
        logits, values = session.run(["logits", "value"], {"observation": observations})
        mine = decode_gmlp((V1_GMLP / new["file"]).read_bytes()).forward(observations)
        assert np.max(np.abs(mine[0] - logits)) < 1e-5
        assert np.max(np.abs(mine[1] - values)) < 1e-5
