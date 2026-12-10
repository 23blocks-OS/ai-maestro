# B054 — The access gate refuses the check-in of a remote agent

**Status:** Done (v0.107.87)
**Type:** Bug
**Created:** 2026-12-09

## Description

With an access token or a verifier module, the gate answers 401 to `POST /api/agents/<id>/heartbeat`: the agent's own token is neither the access token nor a credential the module knows. The agent shows offline, and its address is slowed down. Reported by an operator of remote agents; confirmed in lib/access-token.mjs.

## Why It's Needed

Remote agents are used most on hosts that have a gate.

## Business Case

An agent that works but shows offline is not trusted.

## Implementation Plan

The gate accepts an agent's own token for that agent's heartbeat only: no subject, no role, no other path.

Not covered: a Docker agent on Linux reaches its host over plain HTTP from the Docker network, which the gate refuses for every token.
