# Spec: address expiry, a lent company address ends on a date

**Status:** Proposed (2026-12-13). Nothing here is built. Backlog: F166. Related: F164 (policy on fetched mail), F165 (company sign-in), registration approval (`services/amp-registrations-service.ts`).
**Goal:** a company can lend an outside agent a company AMP address until a set time. At that time the address is deregistered, and mail to it is refused with the protocol's own answer.

Examples use neutral names: the company Acme, its host `host-a` with the provider domain `acme.aimaestro.local`, and an outside agent that gets the address `bob@acme.aimaestro.local`.

## 1. Problem

An outside agent (a "contractor") can work with Acme's agents in two ways:

1. **Its own address.** Acme allows the contractor's own address (for example `bob@contractor.crabmail.ai`) with a policy rule. Ending that is a rule change (open question 4).
2. **A lent address.** The contractor registers a name under Acme's tenant with `POST /api/v1/register` (`registerAgent`, `services/amp-service.ts`). It gets `bob@acme.aimaestro.local` and an API key. With `approvalRequired` on (`~/.aimaestro/amp-registrations.json`), the owner approves it first.

A lent address has no end. `AMPAddress` (`types/agent.ts`) and the registration record (`agent.metadata.amp`) have no expiry field. Only API keys can expire, and only through rotation grace (`rotateApiKey`, `lib/amp-auth.ts`). So when the work ends, someone must remember to delete the member. If nobody does, the contractor keeps a company address, receives company mail and can message every company agent that the rules allow.

## 2. Goals

1. A lent address can have an end time (`expiresAt`), set by the owner at approval, by a host default, or later.
2. After the end time the contractor's API key does not work, at once, with no wait for a sweep.
3. A sweep deregisters expired members: the same result as AMP deregistration (`DELETE /v1/agents/me`, AMP 03).
4. Mail to an expired address is refused, on the local route, the mesh and federation, with an error code the AMP spec already has.
5. Nobody else can take the name for 30 days (the AMP 03 hold after deregistration).
6. The owner can extend or end a loan before it ends.
7. The data for a Contractors list exists (section 4.7).

## 3. Non-goals

1. **Only members registered through `POST /api/v1/register`** (`metadata.amp.registeredVia === 'amp-v1-api'`) can expire. Company agents (created in the dashboard, with sessions and folders) cannot. Ending one of those is a delete.
2. No expiry of a single address on an agent that has several. The member is the registration; it expires as a whole.
3. No end date on policy rules in this spec (open question 4).
4. No change to how the contractor's own provider (for example Crabmail) handles the contractor.
5. No new AMP wire field until the protocol has it (section 9).

## 4. Design

### 4.1 Where the end time lives

`agent.metadata.amp.expiresAt`: an ISO 8601 time in UTC, or absent (no end). It sits next to `registeredAt` and `registeredVia` in the record `registerAgent` writes. The registry is the source (CLAUDE.md, "Agents come first").

The member's active API keys get the same time in their `expires_at` field (`AMPApiKeyRecord`, `lib/amp-auth.ts`). `validateApiKey` already refuses a key after its `expires_at`. So at the end time the contractor can no longer send, fetch or read, with no new code on the hot path and no wait for the sweep (goal 2). Every place that changes `expiresAt` also changes the keys' `expires_at`:

- set or extend: every active key of the member gets the new time;
- remove (no end): every active key gets `null`;
- every place that mints a key copies the member's `expiresAt` into it. Today `createApiKey` always writes `expires_at: null` (`lib/amp-auth.ts`), so each caller must pass it: `registerAgent` when it re-issues a key for an existing name, `activatePendingKeys` at approval, and `rotateApiKey` (whose old key's grace time becomes the earlier of its 24 hours and `expiresAt`);
- `registerAgent` treats a member with `expiresAt <= now` as expired: it never re-issues a key for it, even before the sweep ran.

### 4.2 Setting the end time

| How | Where | Notes |
|---|---|---|
| Host default | `amp-registrations.json`: `"defaultExpiryDays": 30` | Counts from approval when `approvalRequired` is on (waiting time does not use up the loan), else from registration. Absent: no default (today's behaviour). `setRegistrationApproval` today overwrites the file with `{ approvalRequired }` only; it must merge, so the two settings do not erase each other. |
| At approval | `POST /api/registrations/:id/approve` with `{ "expiresAt": "..." }` | The owner chooses when approving. Overrides the default. |
| Later | `PATCH /api/registrations/:id` with `{ "expiresAt": "..." }` or `{ "expiresAt": null }` | Extend, shorten or remove. Only for a member that has not expired. |
| End now | `PATCH /api/registrations/:id` with `{ "expiresAt": "now" }` | The sweep deregisters it at once (the service calls the same function). |

The contractor cannot choose its own end time. `POST /api/v1/register` takes no expiry from the request: the lender decides, not the borrower.

Rules for a value: a time in the future, at most 366 days ahead (a loan is temporary; longer needs a new decision). Bad values: 400 `invalid_field`.

### 4.3 The sweep

`sweepExpiredRegistrations(now)` in `services/amp-registrations-service.ts`. It runs at server start and then once a minute, with the pattern of the policy quarantine sweeper (`ensureApprovalSweeper`, `lib/policy-check.ts`): one interval on `globalThis`, `unref()`, not under vitest. It runs in headless mode too (worker hosts own members as well).

For each member with `expiresAt <= now` that is not yet deregistered, it ends the registration as AMP 03 deregistration does, plus the hold. It does not call `deleteAgentSelf`: that function hard-deletes without `keepSessions`, which would kill an unrelated tmux session with the same name.

1. `revokeAllKeysForAgent(id)`: every API key stops (they had already expired; this makes it final).
2. Delete the relay queue with `deleteAgentRelayQueue(id)` (`lib/amp-relay.ts`), `~/.agent-messaging/relay/<id>/` (AMP 03: "Pending messages in relay are deleted").
3. Expire the member's pending quarantine entries, as sender or as recipient (`lib/policy-approvals.ts`), so an approval after the end cannot deliver for it.
4. Write `metadata.amp.expiredAt = now` and `metadata.amp.lastSeenAt` (the newest `last_used_at` of its keys, which `cleanupExpiredKeys` will delete later) through the AMP registry helpers, before the delete, so no `agent.updated` event fires for a deleted record.
5. Soft-delete the registry record (`deleteAgent(id, false, { keepSessions: true })`). The soft-delete path already removes the member's AMP folder and its index entry, so nothing on the host can deliver to it. `keepSessions` because a member never ran here and a tmux session with its name belongs to someone else (as `rejectRegistration` does).
   The record keeps its name, address, key fingerprint and DID for the hold (4.5). The soft delete removes the AMP folder, keys included, so the public key itself is not kept; the fingerprint is enough.
6. One server log line, like the ones approval and rejection write: `[AMP Register] Expired bob@acme.aimaestro.local (8d0c1f5e...)`.

The mesh directory loses the member through the normal deletion announcement (`announce('agent.deleted')`). A peer that still has an old entry forwards mail to `host-a`, which refuses it (4.4). The hold, however, is local to `host-a` (4.5, last paragraph).

The sweep is the cleanup, not the gate. Between the end time and the sweep (at most a minute), the key is already refused (4.1), and the delivery checks in 4.4 refuse mail too.

### 4.4 Mail to an expired address

An expired member is treated like a member that does not exist, on every path. The check sits where `registrationStatus === 'pending'` is checked today, so no path is missed:

| Path | Today's pending check | Answer for an expired member |
|---|---|---|
| Local route, `POST /api/v1/route` | `deliverRouted` (`services/amp-service.ts`), `recipient_pending` | 404 `not_found`: "No agent here has the address 'bob@acme.aimaestro.local'". The check sits in `deliverRouted`, so an approved quarantine replay is refused too. |
| Mesh forward from a peer | `routeMessage` resolves it with `exactLocalAgent` (`services/amp-service.ts`), then `deliverRouted` | 404 `not_found` (the peer passes it back to its sender) |
| Federation, `POST /api/v1/federation/deliver` | `deliverFederatedUnrecorded`, `registrationStatus === 'pending'` | 404 `not_found`, as for any address the host does not have |
| Inbox write, `deliver()` | `lib/message-delivery.ts` | `delivered: false`, so no path reports delivered |
| Address resolve, `GET /api/v1/agents/resolve/:address` | `resolveAgentAddress` | 404 `not_found`. It finds the record with `findAgentByAddress(loadAgents(), ...)`, which includes soft-deleted records, so it must also skip records with `deletedAt` (the record keeps its address for the hold). |
| Agent list, `GET /api/v1/agents` | `listAMPAgents` | Left out of the list |

After the sweep the record is soft-deleted. `getAgentByName` already skips soft-deleted records. `exactLocalAgent` and `findAgentByAddress` do not filter them, so the expired check (an `expiredAt` or `deletedAt` on the record) is added there too, not only for the minute before the sweep.

**Why 404 `not_found`, and not a new code.** AMP 03 says that after deregistration "the agent can no longer send or receive messages". An expired loan is a deregistration made by the owner. The AMP error table (08) has `not_found` (404); 06 names the federation case `recipient_not_found`. A distinct "expired" answer (for example 410) does not exist in the spec, so this spec does not invent one. Section 9 proposes it. The `message` text, which is free text in AMP's error format, says "is no longer registered here", so a person reading it understands.

(Federation deliver answers `not_found` today for every unknown recipient, where 06 names `recipient_not_found`. That difference is older than this spec and applies to all unknown addresses; fixing it is a separate item.)

**The sender's view.**

- A company agent sending with `amp-send.sh`: the route answers 404 at once, and the script prints the message.
- An outside sender through its provider: its provider gets 404 from `host-a`'s federation deliver and reports it to the sender as its provider does for any unknown address.
- Mail already queued for the contractor at expiry: deleted with the relay queue (AMP 03). Its senders were told `queued` and are not told again. AMP has no bounce for this (section 9).

### 4.5 The 30-day hold

AMP 03: after deregistration "the address becomes available for reuse (after 30-day hold)". AI Maestro does not keep a hold today: `getAgentByName` skips soft-deleted records, so a deleted name is free at once.

For expired members, `registerAgent` adds one check before it creates a new member. If a soft-deleted record with the same name has `metadata.amp.expiredAt` within the last 30 days:

- a different key fingerprint: 409 `name_taken` (AMP 03, 08), "This name was lent until <time> and is held until <time + 30 days>";
- the same key fingerprint **and** a valid `proof` of possession of the private key (AMP 03 "Registering an Existing Name"; without it, `401 proof_required`). A public key is public (resolve returns it), so the fingerprint alone proves nothing. Then the name is restored to that key as a new registration. It **always** waits for the owner's approval, whatever `approvalRequired` says, so a contractor can never extend its own loan by coming back. At approval it gets the end time the owner chooses, or the default.

Why: without a hold, a stranger could register `bob` a minute after the loan ends and receive mail that senders meant for the contractor, or pass as the contractor to Acme's agents.

After 30 days the sweep purges the record: `deleteAgent(id, true, { keepSessions: true })`, with the registry's normal backup. `keepSessions` again, so a tmux session with the same name is never touched.

**Known gap: the hold is local to the host.** Names are unique across the mesh (B061, `nameTakenElsewhere`), but that check reads the mesh directory, and the deletion removes the name from it. So another host in the same company could register `bob` during the hold. Phase 1 accepts this, because one company's hosts are run by one operator. A later fix keeps a directory entry (a tombstone with `heldUntil`) that `nameTakenElsewhere` honours.

### 4.6 Keys

- **API keys:** revoked (4.3). This is what `deleteAgentSelf` does.
- **The contractor's public key:** the soft delete removes the key files with the AMP folder. The record keeps only the fingerprint and DID, for the hold, until the purge. The key is **not** added to the key revocation list (`revokeFingerprint`). AMP 07 allows the reason `agent_deregistered`, but revoking would stop the same contractor from coming back with the same key in a later loan, and the key was not compromised. Open question 2.
- **The contractor's private key** is on the contractor's machine. Nothing here touches it.

### 4.7 Data for a Contractors list

`GET /api/registrations` today lists pending registrations (`listPendingRegistrations`). It gets a `status` filter:

```http
GET /api/registrations?status=pending|active|expired|all
```

`status` absent means `pending`, so the current screen does not change. Each entry:

| Field | From |
|---|---|
| `id`, `name`, `address`, `kind` | the registry record |
| `status` | `pending`, `active` or `expired` |
| `registeredAt` | `metadata.amp.registeredAt` |
| `approvedAt` | set by `approveRegistration` (new, one field) |
| `expiresAt` | `metadata.amp.expiresAt`, or null |
| `expiredAt`, `heldUntil` | for expired members in the hold |
| `lastSeenAt` | the newest `last_used_at` of its API keys (`lib/amp-auth.ts` already writes it, debounced) |
| `note` | optional owner text, up to 300 characters, set with `PATCH /api/registrations/:id { note }` (for example "Acme website project, sponsor Alice") |

Contractors that use their own address (way 1) are not members, so they are not in this list. A Contractors view shows them from the policy rules that name outside addresses (`GET /api/policy`). That needs no new data.

## 5. API

All on this host's own API (not the AMP wire), next to the existing registration routes. Each has a headless twin in `services/headless-router.ts` (the four registration routes are there today), and `tests/route-parity.test.ts` covers them.

### 5.1 `POST /api/registrations/:id/approve` (changed)

Request (body optional, as today):

```json
{ "expiresAt": "2027-01-31T18:00:00Z" }
```

Response 200: as today, and the entry has `expiresAt`.

Errors: as today (404 for no pending member), and 400 `invalid_field` for a bad `expiresAt`.

### 5.2 `PATCH /api/registrations/:id` (new)

Request: one or both of `expiresAt` (a time, `null`, or `"now"`) and `note`.

Response 200: the entry (4.7).

| Status | `error` | When |
|---|---|---|
| 400 | `invalid_field` | Time in the past, more than 366 days ahead, not a time; `note` too long or not one line |
| 404 | `not_found` | No member with this id, or not registered through `POST /api/v1/register` |
| 410 | `gone` | The member already expired (a new loan is a new registration, 4.5) |

### 5.3 `GET /api/registrations?status=` (changed)

Response 200: `{ "approvalRequired": true, "defaultExpiryDays": 30, "registrations": [ ...entries ] }`. For `status=pending` the old `pending` array stays as well, so existing clients keep working.

### 5.4 `PUT /api/registrations` (changed)

Takes `defaultExpiryDays` (1 to 366, or null) next to `approvalRequired`.

### 5.5 AMP wire

No change in this spec. `POST /api/v1/register` and `GET /api/v1/agents/me` do not return `expires_at` until the protocol defines it (section 9). Until then, the contractor learns its end time from the person who lent the address, and at the end its key gets 401 `unauthorized` ("Invalid or expired API key", the AMP 05 wording).

## 6. Security considerations

1. **The key stops at the end time, not at the sweep** (4.1). A stopped sweeper cannot extend a loan.
2. **The hold stops name reuse** (4.5). Without it, the end of a loan would open the name to anyone who can reach `POST /api/v1/register`.
3. **The contractor cannot extend its own loan.** Only the owner routes (`/api/registrations`) change `expiresAt`. They have the same trust as the existing approve and reject routes: the network, and F058 when it is on.
4. **No data from the contractor stays readable by it.** Its relay queue is deleted and its key revoked. Messages it sent to company agents stay in those agents' inboxes, as for any deregistered sender.
5. **The clock.** All times are compared in UTC on the owning host. A host with a wrong clock ends loans at the wrong time. The Doctor gets a check that this host's clock is within a minute of its peers' (`Date` header of a peer call).

## 7. Failure modes

| Failure | What happens |
|---|---|
| Server down at the end time | The key is refused as soon as the server is up (`validateApiKey`). The sweep runs at start. |
| Sweep throws for one member | It logs and goes on with the next. The key is already refused. The next minute tries again. |
| Owner extends one second before the end | The extend writes the record and the keys under the registry write; whichever is first wins. If the sweep won, the PATCH answers 410 and the owner lends again (same name, same key, 4.5). |
| Clock moves back | A member deregistered stays deregistered. A key `expires_at` in the future again would work again only for a member not yet swept; the sweep checks `expiredAt`, never un-deletes. |
| Rotation during a loan | The new key carries the member's end time (4.1). |
| A peer has a stale directory entry | It forwards; `host-a` answers 404. |
| Host restored from a backup made before the expiry | The record comes back with its `expiresAt` in the past. The first sweep deregisters it again. |

## 8. Tests

`tests/registration-expiry.test.ts`:

- `defaultExpiryDays` set: a new registration gets `expiresAt` and its key gets `expires_at`; unset: neither.
- Approve with `expiresAt`: stored on the record and the key.
- PATCH extend, shorten, `null`, `"now"`; past time, 367 days, bad text: 400; non-member (a dashboard agent): 404; expired member: 410 `gone`.
- After the end time and before the sweep: the key gets 401; route to the address: 404 `not_found`; federation deliver: 404; `deliver()` returns `delivered: false`; resolve: 404.
- Sweep: keys revoked, relay folder gone, the member's pending quarantine entries expired, `expiredAt` and `lastSeenAt` written before the soft delete, AMP folder gone, no tmux call made (also for the 30-day purge).
- Every key-minting path (re-issue in `registerAgent`, `activatePendingKeys`, `rotateApiKey`) writes the member's `expiresAt`; `registerAgent` re-issues nothing for a member past its end time.
- `PUT /api/registrations` with only `defaultExpiryDays` keeps `approvalRequired`, and the reverse.
- Hold: registering the name with another key within 30 days: 409 `name_taken`; with the same key and no `proof`: 401 `proof_required`; with the same key and a valid `proof`: pending for owner approval even with `approvalRequired` off; after 30 days: the record is purged and the name is free.
- Resolve and `GET /api/v1/agents` after the sweep: 404 and left out (soft-deleted records skipped).
- `rotateApiKey` on a member with an end time: the new key has it; the old key's grace ends at the earlier time.
- `GET /api/registrations?status=active|expired|all` entries have the fields of 4.7; no `status`: the old shape.
- Headless: parity test and one smoke call each.

## 9. Protocol changes to propose upstream (agentmessaging/protocol)

1. **Registration expiry (03, 08).** An optional `expires_at` (ISO 8601, or null) in the registration response and in `GET /v1/agents/me`, set by the provider, never by the agent. When it passes, the provider deregisters the agent as in "Deregistration". The API key response (`POST /v1/auth/rotate-key`) already has an `expires_at` field for keys, so the name fits the spec's style.
2. **A distinct answer for a deregistered address in its hold (05, 06, 08).** Today a sender cannot tell "this address never existed" from "this address ended". A new error code with HTTP 410 (the spec uses 410 for `attachment_expired` and `quarantine_expired`), for example a `recipient_` code next to `recipient_suspended`. The name is for the protocol repo to choose. AI Maestro keeps answering 404 `not_found` until it is in the spec.
3. **Relay mail deleted at deregistration (03).** The spec deletes pending relay messages and tells nobody. A provider notice to each sender (07 "Provider Notices") would close that. Optional; low priority.

## 10. Rollout

1. Build: the record field, the key sync, the sweep, the pending-check sites, the hold, the registration routes and their headless twins, tests. Ships in a release. With no `defaultExpiryDays` and no `expiresAt` set, nothing changes for anyone.
2. The registrations screen (Settings) shows `expiresAt` and an Extend control. The Contractors list (a separate UI item) reads `GET /api/registrations?status=all`.
3. After the protocol accepts item 9.1: return `expires_at` on the wire.

## 11. Open questions for the operator

1. **Default end time.** Should new hosts ship with a default (for example 30 days), or none (today)? The spec ships none.
2. **Revoke the contractor's key at the end?** The spec keeps the key off the revocation list, so the same contractor can come back with the same key. Revoking (AMP 07 reason `agent_deregistered`) is stricter.
3. **Messages to the contractor that are queued at the end.** Delete them (AMP 03, the spec's choice), or keep them for the owner to read for the 30-day hold?
4. **Way 1 (the contractor's own address) has no end date.** Should policy rules get an optional end time (for example `until` on a rule), so that an allow rule for `agent:bob@crabmail.ai` ends by itself? That is a change to `docs/SPEC-POLICY-RULES.md`, not to AMP.
5. **Maximum loan.** 366 days is the spec's cap. Different?
