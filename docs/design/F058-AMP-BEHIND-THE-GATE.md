# AMP behind the access gate (F058 follow-up)

Status: approved by the owner (2026-12-12), partner review requested. Applies only when the access gate is on
(a shared token is set or a verifier module is loaded). With the gate off, the network stays the trust boundary and
nothing here changes.

## Problem

With the gate on, `/api/v1/*` is open by default (`AIMAESTRO_ACCESS_TOKEN_AMP=open`). On a host whose door is a public
load balancer:

1. `POST /api/v1/register` gives a new name in the host's tenant an AMP API key with no credential, unless
   `approvalRequired` is set in `~/.aimaestro/amp-registrations.json`. That key can message the host's agents (signed,
   same tenant, so `verified`) and list the tenant's agents.
2. `POST /api/v1/route` accepts `X-Forwarded-From: <known host id>` with no credential as mesh traffic, with a sender
   address the caller chooses. `AMP_REQUIRE_SIGNATURES=1` does not cover mesh-forwarded messages.
3. `AIMAESTRO_ACCESS_TOKEN_AMP=require` would close both, but it also refuses the host's own AMP clients: amp-*.sh on
   remote agents, the agent-container's pull and the gateways send their AMP API key as the Bearer. The gate treats it
   as a wrong token (401) and counts it per address, so behind a load balancer every client is soon slowed down (429).
4. The gateways have AMP keys but do not sign their `/api/v1/route` calls, so `AMP_REQUIRE_SIGNATURES=1` refuses every
   gateway message.

## Changes

### A. The gate accepts an approved AMP API key on `/api/v1/*` (AI Maestro)

When the gate is on and `amp` is `require`: a request to `/api/v1/*` (not `/.well-known/*`) whose Bearer has the AMP
key shape (`amp_live_sk_` or `amp_test_sk_`) and passes `validateApiKey` (the same check the AMP routes use, which
refuses a pending or revoked key) is allowed, with why `amp-key`, no subject and no role. Such a Bearer is never
counted toward the slow-down, valid or not: AMP clients share the load balancer's address, and the AMP route refuses a
bad key itself. Any other Bearer is checked as today.

Two routes pass with no credential when `amp` is `require`, because each checks its caller itself:

- `POST /api/v1/register` only while `approvalRequired` is on: a new registration gets a pending key that is refused
  everywhere until an operator approves it (`POST /api/registrations/<id>/approve`, loopback or an accepted credential).
  With `approvalRequired` off, register needs a credential like any other route.
- `POST /api/v1/federation/deliver`: it verifies the sending provider's signature.

`GET` and `PUT /api/v1/attachments/<id>/content` pass with a valid signed link (`?token=`), with why `attachment-link`:
the client sends no key with it, because the link also goes to other providers. The gate checks the signature itself,
because the route reads the whole upload first.

health (status-only), info and the well-known document stay open under require, as AMP 08-api says they need no authentication.

Partner review (2026-12-12), folded in:

- **Refusal codes.** A pending, revoked or unknown AMP key gets 401 at the gate (403 for a token over plain HTTP), never
  503: an AMP-shaped Bearer on `/api/v1/*` is decided by the AMP key check alone, before the verifier is asked, so a
  declared verifier that is not loaded cannot turn it into a 503. The AMP route answers a bad key with 401 itself. A
  front desk that retries 5xx and 429 and drops other 4xx therefore drops these, as it should.
- **A process-wide cap.** AMP-shaped Bearers are not counted per address, so refused ones are counted for the whole
  process: past 300 a minute (`AMP_REFUSALS_PER_MINUTE`), a refused one gets 429 until the minute rolls over. A valid key
  is never capped (it is still checked, so the cap bounds the refusals, not the lookups). Guessing is not the worry: a
  key is 32 random bytes (lib/amp-auth.ts `KEY_LENGTH`).
- **A cap on waiting registrations.** While `approvalRequired` is on, a registration that would create a new record is
  refused with 429 `pending_limit` when about 50 are already waiting (read, then written: parallel registrations can pass it by one or two) (`MAX_PENDING_REGISTRATIONS`, counted from the registry's
  `registrationStatus: 'pending'` records), so an anonymous caller cannot flood the owner's list.
- **Approval needs a credential.** `POST /api/registrations/<id>/approve` is not under `/api/v1/` and is no open path:
  with the gate on it needs the shared token, a verifier credential or loopback. An AMP key does not open it.

### B. `X-Forwarded-From` needs a credential when the gate is on (AI Maestro)

When the gate is on, `/api/v1/route` treats a request as mesh-forwarded only when it passed the gate with the shared
token, a verifier credential or loopback (the mesh's own calls send the shared token through `hostAuthHeaders`).
Otherwise `X-Forwarded-From` is ignored and the request must authenticate as an agent like any other. Without the marker server.mjs also drops `X-Forwarded-From` itself, so no other route (the quarantine routes' `askerOf` made such a caller a peer host) can read it (partner review, 2026-12-12). server.mjs strips
an internal marker header (`x-aimaestro-mesh-ok`) from every request, in `headers` and `rawHeaders`, before the gate runs,
and sets it only in that case; the route reads the marker, never the caller's headers. The same strip covers the
other internal headers (health-full, subject). Gate off: the marker is always set, so nothing changes. Mesh forwards
from `lib/message-send.ts` did not send the peer's token; they do now, like `forwardToHost`.

### C. Gateways sign their route calls (aimaestro-gateways)

Every gateway signs the `/api/v1/route` request with the Ed25519 key it made at bootstrap, as AMP's envelope signature,
over the same fields and in the same format the amp-send script signs (`from|to|subject|priority|in_reply_to|payload
hash`). After C, `AMP_REQUIRE_SIGNATURES=1` is safe to turn on for hosts that use the gateways.

## Order

C and A/B are independent. A host behind a public door turns on, in order: `approvalRequired` (safe today), then
`AMP_REQUIRE_SIGNATURES=1` after C is deployed on its gateways, then `AIMAESTRO_ACCESS_TOKEN_AMP=require` after A/B.

## Protocol

No new wire terms: A uses AMP's own API key, B is AI Maestro's gate and mesh, C is AMP's standard envelope signature.
