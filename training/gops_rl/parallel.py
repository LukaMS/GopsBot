"""Play an expensive agent's games in worker processes (plan 2.7).

The search bots spend almost all their time on per-game work: a network pass over every child
position and, from five cards per hand, an exact endgame solved in plain Python. One process uses
one core for the Python part. ``ParallelAgent`` splits every batch of games into contiguous chunks,
one per worker process, and each worker runs its own copy of the agent on its chunk. The same games
always go to the same worker, so a stateful agent (the exploiting Expert follows each game from
round 1) sees whole matches.

The workers only compute bid probabilities; the bids are drawn here, from one random stream for the
whole batch, as ``ValueSearchAgent.choose_batch`` draws them. A search bot's probabilities don't
depend on how the batch is split (its network values are bit-identical for any chunk and thread
count, which a test checks), so a parallel search bot plays exactly the same bids as the serial one
with the same seed. Other agents keep their distributions but draw from a different stream.
"""

from __future__ import annotations

import multiprocessing
import os
import traceback

import numpy as np

from .agents import Agent, action_probabilities
from .search import sample_bids
from .vector_env import BatchState


def default_workers() -> int:
    """One worker per physical core (``os.cpu_count`` counts logical ones), at most 8."""
    return max(1, min(8, (os.cpu_count() or 2) // 2))


def _serve(connection, spec: str, index: int, seed: int, device: str) -> None:
    """A worker: build the agent from its spec, then answer probability requests until told to stop."""
    import torch

    from .league_eval import parse_agent_spec

    torch.set_num_threads(1)
    try:
        agent = parse_agent_spec(spec, torch.device(device), seed)[index]
        connection.send(("ready", agent.name, getattr(agent, "observation_version", 1)))
    except Exception:  # noqa: BLE001 - reported to the parent, which raises it
        connection.send(("error", traceback.format_exc()))
        return
    while True:
        message = connection.recv()
        if message[0] == "close":
            return
        try:
            connection.send(("ok", action_probabilities(agent, *message[1:])))
        except Exception:  # noqa: BLE001
            connection.send(("error", traceback.format_exc()))


class ParallelAgent:
    """The agent ``parse_agent_spec(spec)[index]``, with each batch's games spread over ``workers`` processes.

    Call ``close()`` when done (it is also a context manager); the workers are daemons, so they
    also end with this process.
    """

    def __init__(self, spec: str, workers: int, seed: int = 0, index: int = 0, device: str = "cpu"):
        if workers < 1:
            raise ValueError("workers must be at least 1")
        self.spec = spec
        self.random = np.random.default_rng(seed)
        context = multiprocessing.get_context("spawn")
        self._connections = []
        self._processes = []
        try:
            for _ in range(workers):
                parent, child = context.Pipe()
                process = context.Process(target=_serve, args=(child, spec, index, seed, device), daemon=True)
                process.start()
                child.close()
                self._connections.append(parent)
                self._processes.append(process)
            replies = [self._receive(connection) for connection in self._connections]
        except BaseException:
            self.close()
            raise
        self.name = replies[0][1]
        self.observation_version = replies[0][2]

    @property
    def workers(self) -> int:
        return len(self._connections)

    def reseed(self, seed: int) -> None:
        self.random = np.random.default_rng(seed)

    def _receive(self, connection):
        reply = connection.recv()
        if reply[0] == "error":
            raise RuntimeError(f"A worker for '{self.spec}' failed:\n{reply[1]}")
        return reply

    def action_probabilities(self, observations, legal_masks, state: BatchState, players) -> np.ndarray:
        count = observations.shape[0]
        seats = np.broadcast_to(np.asarray(players, dtype=np.int64), (count,))
        chunks = [chunk for chunk in np.array_split(np.arange(count), self.workers) if chunk.size]
        for connection, chunk in zip(self._connections, chunks):
            part = slice(int(chunk[0]), int(chunk[-1]) + 1)
            sub_state = BatchState(
                state.deck_size,
                state.round_number,
                np.asarray(state.current_prize)[part],
                np.asarray(state.carried_pot)[part],
                np.asarray(state.scores)[part],
                state.ties,
            )
            connection.send(("probabilities", observations[part], legal_masks[part], sub_state, seats[part].copy()))
        # Collect every reply before raising, so no answer is left in a pipe.
        replies = [connection.recv() for connection, _ in zip(self._connections, chunks)]
        for reply in replies:
            if reply[0] == "error":
                raise RuntimeError(f"A worker for '{self.spec}' failed:\n{reply[1]}")
        return np.concatenate([reply[1] for reply in replies])

    def choose_batch(self, observations, legal_masks, state, players) -> np.ndarray:
        return sample_bids(self.action_probabilities(observations, legal_masks, state, players), legal_masks, self.random)

    def close(self) -> None:
        for connection in self._connections:
            try:
                connection.send(("close",))
            except (BrokenPipeError, OSError):
                pass
        for process in self._processes:
            process.join(timeout=10)
            if process.is_alive():
                process.terminate()
        for connection in self._connections:
            connection.close()
        self._connections, self._processes = [], []

    def __enter__(self) -> "ParallelAgent":
        return self

    def __exit__(self, *exc) -> None:
        self.close()


def parallel_if_worthwhile(agent: Agent, spec: str, workers: int, seed: int, index: int = 0, device: str = "cpu") -> Agent:
    """``agent`` itself, or a ``ParallelAgent`` for it when it is a search bot and ``workers`` > 1.

    Only the search bots (search, search-endgame, exploit and the Expert tier) are slow enough for
    the workers to pay off; for the others the inter-process traffic would cost more than it saves.
    """
    from .search import ValueSearchAgent

    if workers <= 1 or not isinstance(agent, ValueSearchAgent):
        return agent
    parallel = ParallelAgent(spec, workers, seed, index, device)
    if parallel.name != agent.name:
        parallel.close()
        raise RuntimeError(f"Worker built '{parallel.name}' for '{spec}', expected '{agent.name}'")
    return parallel
