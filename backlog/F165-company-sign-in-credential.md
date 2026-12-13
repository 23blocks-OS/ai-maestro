# F165 — Company sign-in: one call sets an agent's subscription token

**Status:** Proposed
**Type:** Feature
**Created:** 2026-12-13

## Description

A company machine sends one agent a Claude subscription token in one call, `PUT /api/agents/:id/credential`. The host
writes or replaces the agent's own vault entry (`SIGNIN_<id>`), points the agent at it (`oauth-token`), writes one
audit line with the entry name, and does nothing else: no wake, no restart, no value in any answer or log. The call
must pass this host's F058 gate with a credential (Bearer token or the dashboard cookie), never by loopback; a host
with no token refuses it. On token hosts the PATCH step that points an agent at a new vault name needs the same, which
closes today's three-call path. Spec:
[docs/SPEC-COMPANY-SIGN-IN.md](../docs/SPEC-COMPANY-SIGN-IN.md).

## Why It's Needed

- Today it takes two calls, and the secret-request answer cannot replace an entry (PR #1187), so a token cannot be
  rotated through the API.
- Replacing an agent's token moves all its model traffic to another account, so this one route needs proof that the
  caller is the company.

## Business Case

Companies that run their agents on their own subscription need a safe way to set and rotate the token. Known risk:
storing Claude.ai tokens may conflict with Anthropic's terms; way A is the operator's explicit choice.

## Implementation Plan

1. `setSignInCredential` in `services/agents-core-service.ts`; route and headless twin.
2. server.mjs sets an internal header when the gate passed with a credential over a safe transport; the route and
   the PATCH grant check read it.
3. `secret.grant` policy check; per-agent lock; decision log line.
4. Tests (`tests/company-sign-in.test.ts`), API docs with the terms note.
