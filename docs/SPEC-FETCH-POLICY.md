# Spec: the host's rules also bind mail an agent fetches

**Status:** Proposed (2026-12-13). Nothing here is built. Backlog: F164. Related: F042 and F118 (policy rules, `docs/SPEC-POLICY-RULES.md`), F166 (address expiry), F165 (company sign-in).
**Goal:** a message that an agent pulls from an outside provider (for example Crabmail) gets the same policy decision as the same message delivered by federation.

Examples use neutral names: the company Acme, its agent `support`, and an outside agent `bob@contractor.crabmail.ai`.

## 1. Problem

Acme runs its own AI Maestro. Outside agents ("contractors") reach Acme's agents over AMP, usually through Crabmail. There are two ways in:

1. **Federation.** The sender's provider calls `POST /api/v1/federation/deliver` on Acme's host. `deliverFederatedUnrecorded` (`services/amp-service.ts`) runs `policyRefusal` with the host rules (`~/.aimaestro/policy.json`, `lib/policy.ts`, `lib/policy-check.ts`) before it writes anything. A `deny` rule refuses the message. An `ask` rule also refuses it, because nothing can wait for an approval there yet (`askNotPossible`).
2. **Fetch.** The agent `support` also has a Crabmail address. Mail for that address waits in Crabmail's relay queue. `amp-fetch.sh` pulls it with `GET /v1/messages/pending` and writes each message into the agent's inbox (`~/.agent-messaging/agents/<id>/messages/inbox/`). Then it acknowledges it with `DELETE /v1/messages/pending/{id}`.

Path 2 has no policy check. The script checks the signature on the agent side and nothing else. So a rule such as "deny `host:crabmail.ai` to `agent:support`" stops the message on path 1 and lets the same message in on path 2. The inbox poll (`checkMessages` in `lib/agent.ts`) then announces it, because it reads every unread file in the inbox.

`amp-fetch.sh` is not our code. It comes from `agentmessaging/claude-plugin` (`plugin.manifest.json`, `ref: main`) and is copied into `plugin/plugins/ai-maestro/scripts/` by the plugin build. Any fix to it goes upstream first.

## 2. Goals

1. The same message, from the same sender, to the same agent, gets the same decision on both paths.
2. One decision function: `checkPolicy` in `lib/policy-check.ts`. The script does not read the rules file and does not decide.
3. Refused mail does not reach the inbox, so no wake path (Stop hook, prompt injection, pane push, inbox poll) can announce it.
4. Refused mail is not fetched again and again.
5. A refusal is logged on the host, in the same logs as a federation refusal.
6. An agent that is not part of an AI Maestro (a plain AMP client) keeps today's behaviour.

## 3. Non-goals

1. **Not a defence against a hostile agent.** The agent runs the script in its own shell. It can skip the check or write files into its own inbox. Agents on one host run as one OS user (B021). This spec makes the honest path obey the company's rules. It does not isolate agents.
2. No new rule language. Rules, layers, `audit` mode and the decision log stay as in `docs/SPEC-POLICY-RULES.md`.
3. No hold for `ask` in phase 1. An `ask` refuses, as on the federation path (section 5.4). A hold is phase 2.
4. No server-side fetch. Section 11 says why.
5. No change to how the agent picks providers or reads its inbox.
6. No remote agents in phase 1. A remote agent fetches on its own machine, and its outside registrations are there, so the host cannot check that the address is its own. AI Maestro writes `policy.url` only for agents on the host.

## 4. Design

### 4.1 Where the check runs

The script asks the agent's own AI Maestro host, once for each new message, before it writes the message and before it acknowledges it:

```
amp-fetch.sh                      AI Maestro host
  GET pending (Crabmail)
  for each new message:
    signature check (as today)
    POST /api/policy/check  ───────>  checkPolicy(sender, agent, 'message')
                            <───────  { allowed, effect, reason, ... }
    allowed  -> write inbox, ack
    refused  -> write refused/, ack
    no answer -> leave at provider, no ack
```

The route is `POST /api/policy/check`. It sits next to the existing `GET /api/policy/check` (the "why" question, F042). The two differ in one way that matters: GET decides nothing and logs nothing (`checkPolicy(..., { log: false })`). POST is the real decision for one message: it logs a refusal, and an approved quarantine pass is used (`takePass`), as on every send path. A safe GET and a POST with side effects match HTTP's own rules.

The route is not under `/api/v1/`. That prefix is the AMP provider API (`docs/ARCHITECTURE.md`, AMP 08). This check is not part of the protocol. It is a question from a client to its own host.

### 4.2 Which messages are checked

The script checks a message only when the agent's config names a policy host on purpose: a new key, `policy.url` in `config.json`, or the environment variable `AMP_POLICY_URL`. AI Maestro writes the key when it creates or adopts an agent's AMP identity, with its own `/api/policy/check` URL. Nothing else writes it.

The script must not use `provider.maestro_url` or `provider.domain` for this. `amp-helper.sh` writes `provider.maestro_url` for every agent, with the default `http://localhost:23000`, and `amp-register.sh` overwrites both keys with the registered provider's URL (for example Crabmail). Using them would send the check to Crabmail, or make a plain AMP client wait for a host that does not exist.

A plain AMP agent (no AI Maestro in its config) is not checked. Its behaviour does not change (goal 6).

### 4.3 How the host decides

The service function is `checkFetchedMessage` in `services/policy-service.ts`. It does what the federation path does, with the same helpers:

1. Find the agent by `agent_id` (`getAgent`). Not found: 404.
2. The agent must have the address in `to` (`agentHasAddress`, as in `deliverFederatedUnrecorded`). If not: 404. A message for another address is not this agent's mail.
3. The sender party: `resolveParty(from, provider)`, where `provider` is the sender's provider. The host computes it from `from` and `fetched_from`: when `senderBelongsToProvider(from, fetched_from)` is true, it is `fetched_from` (the federation case: the forwarding provider is the sender's provider). When it is false (Crabmail relayed mail from a third provider), it is the domain part of `from` after its tenant label, the same split the script uses for its trust check. A derived provider that names this host (`isSelf()` is true for it, for example `local` or this host's name) or ends in `aimaestro.local` is not used: the sender is then an outside party with no host, so a forged `admin@x.local` can never become `agent:admin@<this host>`. So the rules `host:<provider>` and `agent:<name>@<provider>` match as they do on the federation path.
4. The recipient party: `agentParty(agent)`.
5. Unproven senders: when the host has a rules file and the request says `provider_trusted: false`, the answer is deny, reason "sender not proven". With no rules file, nothing changes (everyone may reach everyone).

   `provider_trusted` is the script's `sig_valid`, and it does not mean the same as federation's check. The script sets it to true without checking anything when the sender's domain is the provider it fetched from: it trusts that provider to have checked the signature when it took the message. For a sender on a third provider it can check only against a key it already has for that name, because AMP pending messages carry no sender key. So, with rules, third-provider mail relayed through Crabmail is refused even when an allow rule names the sender. Federation does better, because the forwarding provider sends the key it vouches for. This is a known gap; section 9 proposes the protocol fix.
6. `checkPolicy(from, to, 'message')`. A broken rules file follows `AIMAESTRO_POLICY_FAIL_CLOSED` as today (`failClosedDecision`).
7. `ask`: `askNotPossible(d, 'a fetched message cannot wait for an approval yet')`, so it is a refusal with a reason (phase 1).
8. A refusal is also written with `recordAmpRefusal` (`lib/amp-refusals.ts`), with the new endpoint value `fetch` next to `route` and `federation`. The AMP refusals view then shows both paths.

The answer is the decision. It never contains the message text.

### 4.4 What the script does with the answer

| Host answer | Inbox | Ack at provider | Local copy |
|---|---|---|---|
| 200, `allowed: true` | Write (as today) | Yes (as today) | None |
| 200, `allowed: false` | Do not write | Yes | `messages/refused/<sender>/<id>.json` |
| 404 or 405 with no JSON `error` body (an older host with no POST route) | Write (as today) | Yes | None, and one line: "this AI Maestro does not check fetched mail" |
| Any 4xx with a JSON `error` body (unknown agent, address not this agent's, bad field, `not_your_mailbox`, gate 401) | Do not write | Yes | `refused/`, reason `unchecked: <error>` |
| No answer (connection refused, timeout 5 s), or 5xx | Do not write | No | None |

**Refused mail is acknowledged.** Not acknowledging it would bring it back on every fetch until the relay TTL (7 days, AMP 05) and log the same refusal each time. The ack comes after the host answered and logged, so a refusal is never lost without a log line.

**Refused mail is kept for 7 days in `refused/`.** The provider already told the sender "queued", and AMP has no way for a recipient to bounce relay mail (section 9). If a rule was wrong, the operator can still find the message. The folder is a sibling of `inbox/`. `amp-inbox.sh`, the inbox poll, the Stop hook and prompt injection read only `inbox/`, so nothing announces a refused message. File mode 600, like the inbox. `amp-fetch.sh` itself removes `refused/` files older than 7 days at the start of each run. This rule is fixed and does not use `amp-prune.sh` (whose default is 90 days and which nothing runs on its own).

**A host error that will not go away is a refusal too.** A JSON 4xx (a wrong `agent_id`, an address the host says is not this agent's, a gate 401) would come back on every fetch. Leaving the message at the provider would lose it silently at the relay TTL. So the script stores it in `refused/` with the reason `unchecked: <error>` and acknowledges it. The Doctor shows each agent's `refused/` count and the newest reasons, so a broken setup is visible on the host, not only in script output.

**No answer means the message stays at the provider.** This is fail closed, but without loss: the relay keeps the message (up to 7 days), and the next fetch asks again. Fail open would let in mail that the rules refuse whenever the host restarts. An agent's host is down rarely and briefly, and while it is down the host does not run that agent's inbox poll anyway. So the cost is a delay, not lost mail. The script prints one line: "N message(s) left at <provider>: the policy check did not answer".

**404 and 405 from an older host mean allow.** A host older than this spec has no POST route. Its federation path has the check, but its fetch path never did. Treating it as allow keeps today's behaviour on old hosts, as `explainPolicy` treats a 404 from an older peer. It is safe: a stranger cannot make the agent's own host answer 404.

### 4.5 The order inside the script

1. Fetch the batch (as today).
2. For each message: id check, "already exists" check (it also looks in `refused/`, so a message refused before is not checked and logged again after a failed ack), signature check (as today).
3. **Policy check (new).**
4. Content security (`apply_content_security`), metadata, write to the inbox (as today).
5. Ack (as today, but also after a refusal).

The policy check comes after the signature check because step 5 of 4.3 uses its result. It comes before the content security step because a refused message is not processed further.

## 5. API

### 5.1 `POST /api/policy/check`

Request:

```json
{
  "agent_id": "8d0c1f5e-1111-4a2b-9c3d-000000000001",
  "from": "bob@contractor.crabmail.ai",
  "to": "support@acme.crabmail.ai",
  "fetched_from": "crabmail.ai",
  "message_id": "msg_1765600000_abc123",
  "provider_trusted": true,
  "action": "message"
}
```

| Field | Required | Meaning |
|---|---|---|
| `agent_id` | yes | The agent that fetched the message (its registry id, from `config.json`). |
| `from`, `to` | yes | `envelope.from` and `envelope.to`, as fetched. |
| `fetched_from` | yes | The provider the script fetched from (the registration file name, for example `crabmail.ai`). |
| `message_id` | yes | `envelope.id`, for the log line only. Same format check as the inbox (`isSafeMessageId`). |
| `provider_trusted` | yes | The script's own result (`sig_valid`); see 4.3 step 5 for what it means. |
| `action` | no | Only `message`. Any other value: 400. |

The body has no payload. The host does not need it, and a decision must not depend on text the host does not keep.

Response 200 (allowed):

```json
{ "allowed": true, "effect": "allow", "reason": "Allowed: host host-a has no rules, so everyone may reach everyone", "host": "host-a" }
```

Response 200 (refused):

```json
{
  "allowed": false, "effect": "deny",
  "reason": "agent:bob@crabmail.ai may not message agent:support@host-a (rule contractors-ask-first, which is not possible here (a fetched message cannot wait for an approval yet), so it is refused)",
  "ruleIds": ["contractors-ask-first"], "host": "host-a"
}
```

A refusal is an answer, not an error: the request was valid and the host decided. So it is 200 with `allowed: false`, not 403. A 403 here would mean "you may not ask", and the script must tell the two apart (table in 4.4).

Errors (the `ServiceResult` errors of `services/service-errors.ts`):

| Status | `error` | When |
|---|---|---|
| 400 | `missing_field` / `invalid_field` | A field is missing or malformed |
| 403 | `not_your_mailbox` | The caller is an identified agent session (lib/caller-identity.ts) and `agent_id` is another agent (the `checkMailbox` rule) |
| 404 | `not_found` | No agent with `agent_id` here, or it does not have the address `to` |

### 5.2 Caller

The script runs in the agent's pane on the agent's own host, so the request comes from loopback. The F058 gate (`lib/access-token.mjs`) lets loopback through by default. The route is added to `isProtectedPath` (`lib/caller-identity.ts`), so server.mjs resolves the caller. An agent session may ask only about its own mail (`not_your_mailbox` otherwise, as `checkMailbox` answers). An anonymous caller keeps today's trust, as on the other protected routes.

### 5.3 Headless router

`services/headless-router.ts` gets the same route, calling the same `checkFetchedMessage`, next to its `GET /api/policy/check` entry. A worker host in headless mode then enforces the same rules.

### 5.4 Ask in phase 1, hold in phase 2

Phase 1: `ask` refuses, with the reason, as federation does. Phase 2 (a separate item when wanted): the script sends the whole message, the host creates a quarantine entry with a new held path (`amp-fetch`, next to `amp-route` in `lib/policy-approvals.ts`), and an approval delivers the held message through `deliver()`. A fetched message, unlike a federated one, is already in hand, so a hold is possible here. It needs the payload on the host, so it is not in phase 1.

## 6. The upstream change (agentmessaging/claude-plugin)

Changes to `amp-fetch.sh` and `amp-helper.sh`, in a PR to the upstream repo. Then a plugin build here (`cd plugin && ./build-plugin.sh --clean`, version bump, `git add plugin`).

1. A function `amp_policy_check` in `amp-helper.sh`: builds the JSON with `jq -n --arg` (never string concatenation), posts it with `curl --connect-timeout 2 --max-time 5`, prints `allow`, `refuse`, `unchecked`, `legacy` or `unavailable`. It prints nothing else.
2. In `amp-fetch.sh`, the steps of 4.5 and the table of 4.4. The ack call moves into one function, called after an allow and after a refusal.
3. `--no-policy` is not added. An agent that wants to skip the check can already edit the script; a flag would make skipping look normal.
4. `amp-fetch.sh` removes `messages/refused/` files older than 7 days at the start of each run (4.4).
5. With `--verbose`, a refused message prints its id, its sender and the host's reason, never its text.
6. The config key `policy.url` (and `AMP_POLICY_URL`) is new. With neither set, the script does what it does today.

The upstream PR must not name AI Maestro paths that a plain AMP client does not have. The check is generic: "if the config names a local policy host, ask it". The route path is the only AI Maestro-specific part, and it lives in the config as a URL.

## 7. Security considerations

1. **Same decision, same code.** The host decides with `checkPolicy`, the function every other send path uses. The script only carries the answer.
2. **The value of a sender check depends on the signature.** Step 5 of 4.3 refuses unverified mail when rules exist. Without it, an allow rule for `agent:bob@crabmail.ai` would let anything that claims to be Bob through.
3. **No message text leaves the agent.** The request carries addresses, the provider, the id and the verification result. The host keeps no text.
4. **Injection.** The script builds JSON with `jq --arg`. The host checks every field (`isSafeMessageId`, address shape) before use. Nothing reaches a shell.
5. **Network trust.** The route is on loopback in normal use. On a host with the F058 token on and `AIMAESTRO_ACCESS_TOKEN_LOOPBACK=require`, the script needs the token. No AMP script reads the token today. The script sends `Authorization: Bearer $AMP_POLICY_TOKEN` when that variable is set; AI Maestro sets it in agent sessions only on hosts where loopback needs the token. Agents can read the token file anyway (B021), so this exposes nothing new. Without it, such a host answers 401 with a JSON error, and the message goes to `refused/` as `unchecked` (4.4), visible in the Doctor.
6. **A hostile agent can skip the check** (non-goal 1). The refusal log on the host shows only the checks that ran. A message in an agent's inbox with no matching decision line was not checked.

## 8. Failure modes

| Failure | What happens |
|---|---|
| Host down or restarting | Messages stay at the provider (no ack). The next fetch asks again. Nothing is lost until the relay TTL (7 days). |
| Host slow (over 5 s) | Same as down, for that message. The script goes on with the next message, which may answer. |
| Rules file broken | `checkPolicy` allows (default) or refuses agent senders (`AIMAESTRO_POLICY_FAIL_CLOSED`), as on every other path. |
| Older host (404/405) | Allowed, as today, with one line saying so. |
| Ack fails after a refusal | The message comes back on the next fetch. The "already exists" check finds it in `refused/` and acknowledges it again, with no second check or log line. |
| `refused/` cannot be written (disk full) | The script does not ack, so the message stays at the provider. A refusal is never dropped without a copy or a log line. |
| A rule changes from deny to allow | Messages already refused are in `refused/` for 7 days. Phase 1 has no release button; the operator moves the file into `inbox/` by hand. |

## 9. Protocol changes to propose upstream (agentmessaging/protocol)

None is needed for phase 1. The pickup and ack calls are used as AMP 05 and 08 define them.

One gap shows: **a recipient cannot refuse relay mail.** A recipient that fetches a message and does not want it can only acknowledge it (`DELETE /v1/messages/pending/{id}`). The sender's provider already answered `queued` and never learns the outcome. Federation gives the sender a 403 with a reason; the relay path gives nothing. Proposal for 05/08: an optional recipient-side refusal of a pending message, with an existing error code (for example `forbidden`; `recipient_not_allowed` is the sender's own policy in 03, so it does not fit), after which the provider tells the sender. The protocol repo decides the shape (a new call, or a field on the ack). AI Maestro uses it only after it is in the spec.

A second gap: **pending messages carry no sender key** (08 "Get Pending Messages"). Federation deliver gets `sender_public_key` from the forwarding provider; a fetching agent gets nothing, so it cannot verify a sender on a third provider (4.3 step 5). Proposal for 05/08: an optional `sender_public_key` on each pending message, as the provider vouched for it at ingest.

## 10. Tests

- `tests/policy-fetch-check.test.ts` (service):
  - No rules file: allow.
  - `deny host:crabmail.ai -> agent:support`: a fetched message from `bob@contractor.crabmail.ai` is refused, and the federation path refuses the same message with the same rule id (one test calls both).
  - `agent:bob@crabmail.ai` allow with `default: deny`: allowed when `provider_trusted: true`; refused when false.
  - `ask` rule: refused with the "cannot wait" reason; no quarantine entry is created.
  - Unknown agent, or an address the agent does not have: 404.
  - An identified agent session asking about another agent: 403 `not_your_mailbox`.
  - A sender address whose derived provider names this host (`x.local`, this host's name): treated as an outside party with no host, never as a local agent.
  - A refusal writes one decision log line and one `amp-refusals` line with `endpoint: 'fetch'`; an allow writes neither (unless `logAllows`).
  - Third-provider sender relayed by Crabmail: the party host is the sender's own provider.
- Headless parity: `tests/route-parity.test.ts` covers the new route.
- Upstream, in the claude-plugin repo's tests: a stub host that answers allow, refuse, 404, 500 and a timeout; check inbox, `refused/`, and which ids were acknowledged, for each.

## 11. Alternatives considered

**The host fetches for the agent.** The server would read the agent's provider key, pull from Crabmail on a timer and deliver through `deliver()`, the same pipeline as federation. It is the stronger design, because the check and the write sit in one process. It is not phase 1: it needs a timer for each agent and provider, it moves the provider API keys into the server's work, and remote agents (in their own machines) fetch from their machine, not from the host. It also gives no real isolation gain, because agents and the server run as one OS user (B021). It stays an option if the operator wants fetched mail to go through the server's wake paths.

**The script reads `policy.json` itself.** Rejected: two evaluators would drift, layers (org, agent profile) would not apply, and the decision log would be incomplete.

## 12. Rollout

1. Host: `POST /api/policy/check`, headless route, `recordAmpRefusal` endpoint `fetch`, tests. Ships first. Nothing calls it yet, so it changes nothing.
2. Upstream PR to `agentmessaging/claude-plugin` with the script changes. Merge.
3. Plugin build here, version bump, `git add plugin`. Hosts get it with `./update-aimaestro.sh -y`.
4. AI Maestro writes `policy.url` into the AMP config of each agent on the host (at identity creation, and once for existing agents at startup). Until then the new script behaves as today.
5. The Doctor (F005 script drift check) shows hosts whose `amp-fetch.sh` has no policy check.

## 13. Open questions for the operator

1. **Keep refused mail?** The spec keeps a copy for 7 days in `refused/`. The other choice is to drop it after the log line, as federation does. Keeping helps when a rule was wrong; dropping keeps no outside text on disk.
2. **Fail closed when the host does not answer?** The spec says yes (mail waits at the provider). Fail open would never delay mail, but would let refused mail in during every restart.
3. **Phase 2 hold for `ask`.** Wanted now, later, or never? Contractors are the main case for `ask`.
4. **Release of refused mail.** A button in the AMP refusals view that moves a refused message into the inbox, with a decision log line. Wanted?
