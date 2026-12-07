# F137 — A rename moves the agent's AMP address (spec first)

**Status:** Todo (design first; Juan reviews before any code)
**Type:** Feature
**Created:** 2026-12-07

## Description

When the operator renames an agent, its AMP address keeps the old name. Lares is `lares` in the registry but `systemai@rnd23blocks.aimaestro.local` on AMP since 2026-11-08, and mail to the old address returns 404. #946 (route by full address) and #947 (rename moves the address) tried to fix this as a side change and were reverted in #949: changes to delivery are made the right way only.

## Why It's Needed

An agent's name and its address must not disagree. Otherwise people and agents message the wrong one or get a 404, and a freed name can be taken by another agent. Juan's condition: no impersonation and no privilege elevation ("we cannot have agents that lie about their identities").

## Business Case

Renaming is a normal operator action. It must not break messaging or open an identity hole.

## Implementation Plan

1. Write the design first, in AMP terms (check the agentmessaging protocol spec; a gap goes to the protocol repo first):
   - The new address becomes primary; the old one stays as an alias that is reserved and cannot be claimed by another agent.
   - The keys, the id and the messages stay the same.
   - The client's files (`config.json`, registrations), API keys and the known-keys ledger follow, so a message signed over the new `from` verifies.
   - A rename to an address another agent holds is refused, with nothing changed.
   - Agents that already drifted (Lares) are re-aligned once, with the operator's approval.
2. Juan reviews the design.
3. Code in its own branch and its own release. The tests from #947 (`tests/amp-operator-rename.test.ts`) are a starting point.

Related: #946, #947, #949; memory note project-agent-signals (message Lares as `lares`).
