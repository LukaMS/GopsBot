import torch

from training.gops_rl.model import ActorCritic


def test_action_mask_makes_spent_cards_impossible():
    model = ActorCritic(hidden_size=16)
    observation = torch.zeros((64, 56))
    mask = torch.zeros((64, 13))
    mask[:, 4] = 1
    distribution, value = model.distribution(observation, mask)
    assert torch.all(distribution.sample() == 4)
    assert value.shape == (64,)


def test_policy_contract_shapes():
    model = ActorCritic(hidden_size=16)
    logits, value = model(torch.zeros((3, 56)))
    assert logits.shape == (3, 13)
    assert value.shape == (3,)



def test_relu_layernorm_net_and_config_round_trip():
    model = ActorCritic(hidden_size=32, observation_size=60, architecture="relu-layernorm", hidden_layers=3)
    logits, value = model(torch.zeros((2, 60)))
    assert logits.shape == (2, 13) and value.shape == (2,)
    assert model.observation_version == 2
    assert sum(isinstance(layer, torch.nn.LayerNorm) for layer in model.backbone) == 3
    rebuilt = ActorCritic.from_config({"hidden_size": 32, "observation_version": 2, "architecture": "relu-layernorm", "hidden_layers": 3})
    rebuilt.load_state_dict(model.state_dict())


def test_v1_checkpoint_configs_still_load():
    legacy = ActorCritic(hidden_size=16)  # the v1 layout: Linear, Tanh, Linear, Tanh
    rebuilt = ActorCritic.from_config({"hidden_size": 16})
    rebuilt.load_state_dict(legacy.state_dict())
    assert rebuilt.observation_version == 1


def test_arena_gives_each_agent_its_own_observation_version(tmp_path):
    from training.gops_rl.agents import HEURISTICS, PolicyAgent
    from training.gops_rl.arena import play_matchup
    from training.gops_rl.ppo import PPOConfig, save_checkpoint

    seen = []

    class Recorder:
        name = "recorder"
        observation_version = 1

        def choose_batch(self, observations, legal_masks, state, players):
            seen.append(observations.shape[1])
            return HEURISTICS["random"](0).choose_batch(observations, legal_masks, state, players)

    model = ActorCritic(hidden_size=16, observation_size=60, architecture="relu-layernorm", hidden_layers=3)
    config = PPOConfig(hidden_size=16, observation_version=2, architecture="relu-layernorm", hidden_layers=3)
    save_checkpoint(tmp_path / "v2.pt", model, torch.optim.Adam(model.parameters()), 1, config, {})
    agent = PolicyAgent(tmp_path / "v2.pt", torch.device("cpu"))
    assert agent.observation_version == 2
    result = play_matchup(agent, Recorder(), 20, seed=1)
    assert result.wins + result.losses + result.draws == 20
    assert set(seen) == {56}
