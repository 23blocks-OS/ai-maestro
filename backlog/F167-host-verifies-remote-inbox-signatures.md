# F167 — The host checks signatures on a remote agent's inbox itself

**Status:** Pending
**Type:** Feature
**Created:** 2026-12-13

## Description

Since #1198 the dashboard shows a remote agent's inbox by asking its agent server, and every message read from
there is shown as at least `external`, because the agent's machine is another trust domain and its trust labels
are not believed. The host should instead check each message's signature itself: resolve the sender's public key
(locally for agents it knows, else at the sender's provider with `GET /v1/agents/resolve/<address>`, with the same
pin rules the client uses for cross-machine senders) and show `verified` when the signature checks out.

## Why It's Needed

- Today every message from a colleague, relayed through the host and then read back from the agent's machine,
  shows as external. People stop reading a label that is always the same.
- The host can prove a signature without trusting the agent's machine.

## Business Case

Teams that run agents in their own machines read those agents' mail in the dashboard. A trust label that means
something is what keeps prompt-injected mail visible as such.

## Implementation Plan

1. Reuse the sender-key resolution and pin logic from the client work on cross-machine senders (server side).
2. In `lib/remote-agent-inbox.ts`, verify each message from the agent server; `verified` only when the signature
   checks against a key the host resolved itself; otherwise keep `external`.
3. Bound network work per inbox read (cache keys, short timeouts, no resolution for local senders).
4. Tests: verified colleague, forged signature, unknown sender, key change, unreachable provider.
