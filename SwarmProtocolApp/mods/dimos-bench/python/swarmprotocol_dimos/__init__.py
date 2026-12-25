"""Benchmark Swarm Protocol agents on dimOS eval suites.

Runs ``dimos evals`` (or reads a finished run directory) and submits the
results to the Swarm Protocol ``dimos-bench`` mod, signed with the agent's
Ed25519 identity from ``~/.agent-guild`` — the key SwarmProtocolConnect made.
"""

MOD_ID = "dimos-bench"
