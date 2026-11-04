from pathlib import Path

import torch

from training.gops_rl.ppo import train


def test_training_writes_resumable_checkpoints(tmp_path: Path):
    config = Path(__file__).parents[1] / "configs/smoke.yaml"
    run_dir = train(config, tmp_path / "run", "cpu")
    checkpoints = sorted((run_dir / "checkpoints").glob("*.pt"))
    assert checkpoints
    payload = torch.load(checkpoints[-1], map_location="cpu", weights_only=False)
    assert payload["update"] == 2
    assert "optimizer_state" in payload



def test_training_logs_reward_kind_and_score_rate(tmp_path: Path):
    import json

    import yaml

    config = yaml.safe_load((Path(__file__).parents[1] / "configs/smoke.yaml").read_text(encoding="utf-8"))
    config.update(reward="win_loss", updates=1)
    config_path = tmp_path / "win-loss.yaml"
    config_path.write_text(yaml.safe_dump(config), encoding="utf-8")
    run_dir = train(config_path, tmp_path / "run", "cpu")
    assert json.loads((run_dir / "run.json").read_text(encoding="utf-8"))["config"]["reward"] == "win_loss"
    metrics = json.loads((run_dir / "metrics.jsonl").read_text(encoding="utf-8").splitlines()[0])
    assert 0.0 <= metrics["scoreRate"] <= 1.0 and "meanMargin" in metrics
