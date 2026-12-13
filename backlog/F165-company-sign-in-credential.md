# F165 — Company sign-in: one call sets an agent's subscription token

**Status:** Proposed
**Type:** Feature
**Created:** 2026-12-13

## Description

The company machine sends one agent a Claude subscription token in one call, `PUT /api/agents/:id/credential`. For
an agent on the host, the host writes or replaces its vault entry `SIGNIN_<id>_OAUTH` and points the agent at it. For
a remote agent, the host forwards the call with the bearer it already holds to the agent server, which stores the
token on the agent's machine and uses it at the next launch. No wake, no restart, no value in any answer or log; one
audit line on the host. Only the company machine can call it: a separate sign-in token in the host vault, read by a
local runner through `aim-secret exec`, sent only from loopback. On hosts with an F058 token, the credential PATCH that
grants a new vault name also needs an F058 credential. Spec: [docs/SPEC-COMPANY-SIGN-IN.md](../docs/SPEC-COMPANY-SIGN-IN.md).

## Why It's Needed

- Today it takes two calls for an agent on the host, and none for a remote agent.
- Replacing an agent's token moves all its model traffic to another account, so only the company machine may do it.

## Business Case

Companies that run their agents on their own subscription need a safe way to set and rotate the token, also on
platforms where every agent is remote. Known risk: storing Claude.ai tokens may conflict with Anthropic's terms; way A
is the operator's explicit choice.

## Implementation Plan

1. `aim-secret sign-in-token ensure|rotate|off` (prints nothing); server.mjs verdict (loopback, vault match, header stripped).
2. `setSignInCredential`, route and headless twin; host vault path; forward to the agent server for remote agents.
3. Agent server `PUT` and `DELETE /api/credential` (AGENT_TOKEN even from loopback), file store, launcher in the image.
   `DELETE` on the host route removes the company credential (back to Agent sign-in, or the host login for a local agent).
4. PATCH check on F058 hosts; tests at both ends; docs with the terms note.
