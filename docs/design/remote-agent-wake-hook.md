# Wake a suspended remote agent when a message arrives (F163)

**Status: Proposed. Design for Juan's review before code.** Backlog:
[F163](../../backlog/F163-remote-agent-wake-hook.md). It touches message delivery, so it ships in its own release.

A remote agent is a registry record with `deployment.type: 'cloud'` and `deployment.cloud.provider: 'remote'`. It
runs in its own machine (a microVM) with `agent-container/agent-server.js`. The platform that runs the agents' VMs
can suspend a VM when its agent is idle (F151). This spec lets AI Maestro ask that platform to wake the agent when
a message is queued for it, for an agent that asked to be woken by messages.

## The problem

Line numbers are from `origin/main` at v0.107.125.

1. **A message to a remote agent is queued, not delivered.** `services/amp-service.ts` `queueForRemoteAgent`
   (line 1617) writes the message to the agent's relay queue (`lib/amp-relay.ts` `queueMessage`, line 116) and
   answers `200 {status: 'queued', method: 'relay'}`. The agent server pulls the queue with
   `GET /api/v1/messages/pending` when it runs. Two callers:
   - line 1796, `deliverRouted`: every routed message (`POST /api/v1/route`), including a message another host of
     the mesh forwarded here (`isMeshForwarded`) and a held message that a person approved later (F118);
   - line 2682, `deliverFederatedUnrecorded`: a message from another AMP provider.
2. **F073 wake-on-message runs only for local delivery.** `lib/message-delivery.ts` line 152:
   `if (recipient?.preferences?.wakeOnMessage) await wakeIfAsleep(recipient)`, inside `deliver()`.
   `wakeIfAsleep` (line 250) starts a tmux session on this host. The remote branch returns before `deliver()`, so
   `wakeOnMessage` has no effect on a remote agent.
3. **AI Maestro's own remote wake cannot reach a suspended VM.** `wakeAgent` for a remote agent
   (`services/agents-core-service.ts` line 2473) calls the agent server over HTTP (`remoteClientFor(agent)`). When
   the platform has suspended the VM, nothing answers.

Result: a message to a sleeping remote agent waits until something else wakes the VM (a person, a schedule on the
platform, another event).

## What already exists on the platform side

The platform has an agent-wake hook. AI Maestro does not need anything new from it.

```
POST {control plane}/internal/v1/runtimes/{runtime_id}/wake-agent
Authorization: Bearer <the runtime's reporter token>
Content-Type: application/json

{"agent_id": "<AI Maestro agent id>"}
```

| Answer | Meaning |
|---|---|
| `202 {"waking": true}` | Accepted. The VM resumes; the agent server's heartbeat comes back. |
| `403` | The token is wrong or revoked. |
| `404` | The agent is not an agent of that runtime. |
| `429` | Over 10 calls per minute for this company. |
| `503` | The waker is off on the platform. |

## Design

### When AI Maestro calls the hook

After `queueForRemoteAgent` has written the message (the queue did not throw), and only when all of these are true:

1. The hook is configured on this host (see Configuration). Not configured: nothing happens, as today.
2. The recipient has `preferences.wakeOnMessage` (the F073 preference, unchanged).
3. The recipient's VM is not live: no heartbeat younger than `HEARTBEAT_LIVE_MS` (120 s). Use the heartbeat alone,
   not `isOnline` (`services/amp-service.ts` line 573), because `isOnline` is also false for a program hibernated
   inside a running VM (`deployment.cloud.status: 'stopped'`). That case (fresh heartbeat, status `stopped`) uses
   AI Maestro's own `wakeAgent` through the agent server with the F073 preference, never the hook: the platform's wake
   only starts VMs and answers "already up" for a running one.
4. The message has no injection flags (see Content security below).
5. `handOverDue(agentId, messageId)` (`lib/wake-state.ts` line 148) is true. After a call is made,
   `recordWake(agentId, messageId)` is stored, so the same message is not handed over again before its backoff,
   and never more than `MAX_HANDOFFS` times. This is the rule every other wake path follows.
6. No call for this agent is in flight and no call for this agent was accepted (202) in the last
   `AGENT_COOLDOWN_MS` (proposed 3 minutes: one heartbeat interval of 60 s, plus the 120 s live window). This is
   what makes a burst of messages one call. `handOverDue` alone is per message, so ten different messages would be
   ten calls.

One choke point covers every path that queues for a remote agent: the check goes in `queueForRemoteAgent`, not in
its callers. The other `queueMessage` calls in `amp-service.ts` (lines 1702, 1747, 1771, 1813, 2659) queue for an
agent on another host or after a failed local delivery; they are not remote-agent queues and do not change.

### What the call does not change

- The route answer stays `200 {status: 'queued', method: 'relay', queued_at}`. The call is fire and forget, after
  the answer is built: it never delays the route, never changes the status, and its errors never reach the sender.
- The queued message is unchanged. The agent pulls it as today once its VM runs.
- No AMP wire format changes. No new AMP field, no new status. See "Protocol" below.

### Code shape (for review, not code)

- New module `lib/remote-wake-hook.ts`, about the size of `lib/service-secrets.ts`:
  - `remoteWakeConfig()`: reads the config file and the vault value; `null` when either is missing.
  - `maybeWakeRemote(agent, { messageId, payload, verification, senderKeyHex, reason })`: the checks above, then
    the call and its retries, in the background. Never throws.
  - `remoteWakeStatus()`: the last result per agent and overall, for the Doctor check.
  - State on `globalThis` (as `lib/wake-state.ts` does), because `server.mjs` and Next load their own copy of the
    module.
  - `fetch` is injectable (as `lib/remote-agent-client.ts` does with `deps.fetch`) so tests use a fake platform.
- `queueForRemoteAgent` gains one line after `queueMessage` succeeds. It needs the agent record and the
  verification record, which both callers already have.
- `lib/service-secrets.ts`: one more name in `NAMES`, so the token is loaded from the vault at start.
- `services/doctor-checks.ts`: one check (see Status).
- Headless mode: nothing extra. The route and the federation service are the same functions in headless mode
  (`services/headless-router.ts`), so a worker host gets the same behaviour.

## Configuration

Off unless an operator configures it on the host that holds the remote agents.

| What | Where | Why there |
|---|---|---|
| Hook base URL (`{control plane}`) | `~/.aimaestro/remote-wake.json`, `{ "url": "...", "runtimeId": "..." }`, mode 0600 | Host level, not secret. Same pattern as `~/.aimaestro/memory-settings.json` (`lib/memory/settings.ts`). |
| Runtime id | the same file | Host level, not secret. |
| Reporter token | the vault, name `AIM_REMOTE_WAKE_TOKEN`, stored with `aim-secret set AIM_REMOTE_WAKE_TOKEN` | A secret. Read once at start through `lib/service-secrets.ts` (B020 pattern), never written to a file in clear, never in the registry. |

- The URL is joined as `{url}/internal/v1/runtimes/{encodeURIComponent(runtimeId)}/wake-agent`.
- Missing file, missing `url` or `runtimeId`, or no token in the vault: the feature is off and the Doctor check says
  which part is missing.
- The token is loaded at server start (as the other service secrets are). A new or rotated token needs a server
  restart. If that is not good enough, the module can read the vault again on a 403 before it gives up; see open
  question 4.
- No setting in the UI in this item. The file and the vault are enough for the few hosts that need it, and they
  are what the platform's provisioning writes.
- Never taken from a message, a request body or the registry.

## Retries and throttle

Each call has a 10 s timeout. Before each retry the module checks liveness again; if the agent is live (its
heartbeat came back), it stops.

| Result | Action | Log |
|---|---|---|
| `202` | Done. Start the agent cooldown. | `info` |
| `429` | Retry after `Retry-After` if present (capped at 10 min), else after 60 s (the platform's limit is a sliding minute and its wake route sends no `Retry-After` yet). | `warn` |
| `503` | Retry with the backoff below. | `warn` |
| Network error, timeout, other `5xx` | Retry with the backoff below. | `warn` |
| `403` | Stop. No retry for any agent until the token changes (server restart) or 1 hour passes, so a revoked token does not make a call per message. | `error` |
| `404` | Stop for this agent. Retry this agent only for a message after 1 hour. | `error` |
| Other `4xx` (for example 400) | Stop. | `error` |
| Redirect (`3xx`) | Stop. Redirects are not followed (`redirect: 'manual'`), so the token is never sent to another address. | `error` |

Backoff: 30 s, 2 min, 10 min, then give up for this hand-off. The message stays queued; a later message (after the
cooldown and `handOverDue`) can try again.

Throttle in AI Maestro, before the platform's own limit:

- one call in flight per agent, and the per-agent cooldown above;
- `handOverDue` per message;
- no host-wide limiter. The platform's 429 is the limit, and the retry above handles it. A host-wide limiter is
  easy to add later if many agents wake at once; see open question 5.

## Content security

- **No content leaves AI Maestro.** The body is `{"agent_id": "<id>"}` and nothing else. Not the sender, not the
  subject, not the message id. The reason (`message`) and the message id are logged on this host only.
- **Injection-flagged messages never wake an agent.** `deliver()` computes injection flags with
  `applyContentSecurity` (`lib/content-security.ts` line 110) and the trust level
  `verification?.trust ?? (senderPublicKeyHex ? 'verified' : 'untrusted')` (`lib/message-delivery.ts` lines
  101-109). The queue path does not do that today. Before a wake, the module runs the same function, with the same
  trust rule, on the queued payload. Any flag: no call, and one log line with the message id and the flag
  categories. A verified sender (same tenant, valid signature) has no flags, as in `deliver()`. The queued copy is
  not changed: it is still stored as signed, and the agent's own reader wraps it on display.
- **The token.** Read from the vault at start, kept in memory, sent only in the `Authorization` header to the
  configured URL. Never logged; error text that might echo it goes through `redactSecrets`
  (`lib/secret-vault.mjs`). Agents on the same host can use vault entries through `aim-secret exec` (there is no
  per-agent isolation on a host, by design); the token only lets its holder wake agents of that runtime, which a
  message already can.
- **A message cannot pick what is woken.** The agent id comes from the registry record the route resolved, and the
  call is only for a remote agent of this host with `wakeOnMessage` set by its owner.
- **Cost.** A wake resumes a VM, which costs money. A stranger who can reach `/api/v1/route` could keep an agent
  awake by sending messages. The bounds: the sender must pass the route's policy check (F042) and the rate limit,
  the message must be clean of injection flags, `handOverDue` and the cooldown cap the calls, and only agents
  whose owner set `wakeOnMessage` are woken. The platform suspends the VM again when the agent is idle (F151).

## Status and visibility

No new UI.

- **Logs.** One line per decision and per call, prefixed `[RemoteWake]`, in the server log (`logs/pm2-out.log`):
  agent name and id, message id, reason, result (`202`, `429 retry in 60s`, `403 stopped`, `skipped: injection
  flags`, `skipped: live`, `skipped: cooldown`). Never the token, never content.
- **Doctor.** One check, `remote-wake-hook`, category `host`, shown in Settings, Doctor:
  - `pass`, "off (not configured)" when there is no config file; nothing to do.
  - `warn` when the file exists but the token is not in the vault, or the file misses `url` or `runtimeId`.
  - `pass` with the last result ("last wake: agent X, 202, 4 min ago") when the last call succeeded or nothing has
    been called yet.
  - `fail` after a `403` (token wrong or revoked) or a `404`, with the agent and the time.
  - `warn` when the last hand-off gave up after its retries (`429`, `503`, network).
  The state is in memory: it starts empty after a restart.

## Failure modes

| Failure | What happens |
|---|---|
| Hook not configured | Nothing. Same as today. |
| Platform down, network error | Retries, then gives up. The message stays queued; the next message tries again after the cooldown. |
| Token revoked (403) | Stops for every agent for 1 hour or until restart. Doctor `fail`. Messages still queue. |
| Agent not on that runtime (404) | Stops for that agent for 1 hour. Doctor `fail`. Likely a remote agent of another runtime on the same host (open question 2). |
| Over the platform limit (429) | Waits and retries. |
| 202, but the VM never comes back | No heartbeat, so the agent is still not live. The next message after the cooldown calls again; `handOverDue` stops the same message after `MAX_HANDOFFS`. |
| Agent is live but its program is hibernated in AI Maestro (`cloud.status: 'stopped'`, fresh heartbeat) | No hook call: the heartbeat is fresh, so AI Maestro wakes it with its own `wakeAgent` through the agent server (F073). |
| Server restarts between queue and call | The call is lost. `recordWake` is persisted (`~/.aimaestro/wake-state.json`), the cooldown and retries are not. The message stays queued. |
| Two hosts queue for the same agent | Not possible: a remote agent has one home host, and a mesh-forwarded message lands there. |

## Protocol

No AMP change. The route answer, the queue format and the pending-messages API are unchanged. The hook is a
private contract between AI Maestro and the platform that runs the VMs, not an AMP surface, so it needs no
protocol item. If later AMP wants to tell the sender "the recipient is being woken", that is a protocol-repo item
first (a new route status), not part of this work.

## Test plan (vitest)

New file `tests/remote-wake-hook.test.ts`. A fake platform: an injected `fetch` that records requests and answers
from a script (202, 429 with and without `Retry-After`, 503, 403, 404, a thrown network error, a redirect). Fake
timers for the backoff. A temp `HOME` for the config file; the vault through the injectable `Vault` that
`lib/service-secrets.ts` already accepts. `AIM_WAKE_STATE_FILE` unset so wake state stays in memory.

1. Not configured (no file, no token, file without `runtimeId`): no request.
2. Configured, remote agent with `wakeOnMessage`, stale heartbeat: one `POST` to
   `{url}/internal/v1/runtimes/{runtimeId}/wake-agent`, header `Authorization: Bearer <token>`, body exactly
   `{"agent_id":"<id>"}`.
3. No `wakeOnMessage`: no request. Live agent (fresh heartbeat): no request. Fresh heartbeat with status `stopped` and `wakeOnMessage`: no request; `wakeAgent` is called once.
4. A local agent (not remote): no request; local delivery and F073 unchanged.
5. A message with injection flags from an untrusted sender: no request, one log line with the categories. The same
   text from a verified sender: request.
6. A burst of 10 different messages for one sleeping agent: one request. After the cooldown, a new message: one
   more request.
7. The same message id twice: one request (`handOverDue`).
8. 429 then 202: two requests, the second after `Retry-After` (or 60 s without it). 503 three times then 202.
   Network error then 202. Retries stop when the heartbeat comes back between attempts.
9. 403: no retry, no request for another agent within the hour, Doctor `fail`. 404: no retry for that agent,
   another agent still called.
10. Redirect: not followed, the token is not sent to the redirect target.
11. The route answer for a queued remote message is byte-identical with the hook on, off, failing, or slow (the
    fake never answers): `{id, status: 'queued', method: 'relay', queued_at}`, status 200.
12. The federation path (`deliverFederated` to a remote agent) makes the same call as the route.
13. The token never appears in a log line or in the Doctor message.
14. Doctor check: off, misconfigured, last 202, last 403, gave up.

Existing suites that must still pass: `tests/remote-agent-delivery.test.ts`, `tests/remote-agent-delivery-paths.test.ts`,
`tests/remote-agent-heartbeat-route.test.ts` and the wake-state and message-delivery suites.

## Rollout

1. Off by default: a host without `~/.aimaestro/remote-wake.json` and the vault entry behaves exactly as today.
2. Own release (it touches message delivery), with a `changes/` note under Added.
3. The platform's provisioning writes the file and stores the token on the host that holds its remote agents,
   then restarts AI Maestro.
4. Verify on one remote agent: set `wakeOnMessage`, let the platform suspend the VM, send a message, read the
   `[RemoteWake]` line and the Doctor check, see the heartbeat come back and the message pulled.
5. Rollback: delete the config file (or the vault entry) and restart.

## Answered by the platform (2026-12-13)

- **Live agent, hibernated program: the rule.** The platform's wake starts the agent's VM only; when the VM already runs
  it answers "already up" and does not touch the program. So: when the remote agent is live (fresh heartbeat), AI
  Maestro uses its own `wakeAgent` through the agent server (F073 behaviour); the hook is called only when the agent is
  not live (no fresh heartbeat).
- **One runtime per host.** One AI Maestro belongs to exactly one runtime, so the runtime id and the token stay per
  host, in the settings file and the vault, as specified.
- **429.** The wake route sends no `Retry-After` today; treat a 429 as "wait 60 s" (sliding minute, 10 calls per
  company). Read `Retry-After` when the platform adds it.
- **Token.** The token is the runtime's reporter token the host already holds; the platform's provisioning fills
  `AIM_REMOTE_WAKE_TOKEN` from it, so there is one secret.

## Open questions for Juan

1. **Cooldown length.** 3 minutes per agent is proposed. Shorter means faster recovery when a VM fails to resume;
   longer means fewer calls.
2. **Token rotation without a restart.** Reload the vault value on a 403 before giving up, or accept a restart?
3. **Host-wide limiter.** Rely on the platform's 429, or keep AI Maestro under 10 calls a minute itself?
4. **Messages already queued.** A message queued before the hook was configured, or after its hand-off gave up,
   gets no new call until another message arrives. Accept that (no schedule), or let the 5-minute inbox poll also
   ask for remote agents with a non-empty relay queue?
