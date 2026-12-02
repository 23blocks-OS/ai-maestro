# B034 — A message to anyone on a sleeping host is refused, not kept

**Status:** Done (0.107.43)
**Type:** Bug
**Created:** 2026-11-06

## Description

A sender's host finds a recipient by asking its peers. If the recipient's host is down, no peer can answer, so the recipient reads as
unknown and the send fails.

- **Person:** `personHostFor` finds nobody, and `routeMessage` answers 404 "No host holds the person"; a failed forward answers 502.
  There is no queue. Juan's record is on a laptop.
- **Agent:** `checkMeshAgentExists` finds nobody and the recipient is not resolved. The relay queue is reached only when a host
  answered the lookup and then failed, and it needs the agent's id.

Read from the code on 2026-11-06. **Not yet reproduced with a host down**: do that first. Also check whether anything forwards a relay-queued
message later for an agent on another host.

Expected: the message is kept and delivered when the host returns, and reported as queued.

## Why It's Needed

An agent trying to reach a person, or another agent, fails exactly when a host is asleep. Machines sleep; this is normal.

## Business Case

Reliability of the core feature. It is the false-failure twin of the delivery work in 0.36.x.

## Implementation Plan

F089 steps 1 and 2: know the recipient from the directory, then the sender's host holds and retries. One path for agents and people.
Effort: M.

## Fixed in 0.107.41 (2026-12-02); live check pending

Confirmed from the code before the fix: the relay queue (`lib/amp-relay.ts`) is pull-only (an AMP client fetches its own pending messages), so nothing ever forwarded a message queued there for an agent on another AI Maestro host.

- Recipient: when no peer answers, `routeMessage` takes the home host from the mesh directory (F089 step 1): an agent by address or by name (a name clash resolves nothing), a person by id.
- Store and forward: `lib/mesh-outbox.ts`. A forward that fails with no answer (network, timeout, 5xx) is kept in `~/.aimaestro/outbox/` and answered `queued`; a timer in `server.mjs` retries every minute with backoff up to 30 minutes, through the same `forwardToHost` (`forwardOutboxItem`). A 4xx from the host ends it in `outbox/failed/`; after 7 days it goes to `outbox/expired/`. A repeated forward lands on the same inbox file (same envelope id), and the route path has no freshness check, so a late forward is accepted.
- Tests: `tests/mesh-outbox.test.ts`; `tests/person-route.test.ts` (no host answers, the directory names the home, the home is down: queued with the outbox, not 404).
- To do after deploy: stop AI Maestro on one host for a few minutes (with Juan's OK), send to an agent and a person there from another host, check `queued`, restart, check delivery and `[Outbox] ... reached`. A host must have published its directory once before it sleeps; a host never seen (leonidas) is still unknown.

## Live check (2026-12-02) and Done (0.107.43)

- AI Maestro on mini-lola was stopped with pm2 (tmux untouched). A message from this Mac to piano-instructor, which has no running session, answered `Status: queued, Method: mesh`. It waited in `~/.aimaestro/outbox/`. The retry at +1 min failed ("fetch failed"), and the next one was set for +2 min. After `pm2 start` it arrived on that retry: `[Outbox] msg_1796225711036_n3t2l49 reached mini-lola after 2 attempt(s)`. On mini-lola it was signature-verified and written to the inbox.
- Found by the check: the receiving host stored it under a new id and the retry's time. Fixed in 0.107.43: a mesh forward keeps the sender's id (`X-AMP-Envelope-Id`, if well formed) and send time (`_forwarded.forwarded_at`, if not in the future). Tests in `tests/amp-mesh-verification.test.ts`.
