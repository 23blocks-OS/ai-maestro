# Spec: company sign-in, one call that sets an agent's subscription token

**Status:** Proposed (2026-12-13). Nothing here is built. Backlog: F165. Related: #65 (credential profiles, `lib/agent-credential.ts`), F033 (secret requests), F058 (access token), F118 and F128 (`secret.grant`), F164 and F166 (contractor specs).
**Goal:** a company machine can give one agent a Claude subscription token in one call. The call stores the token in the host vault, points the agent at it, and does nothing else.

Examples use neutral names: the company Acme, its host `host-a`, its agent `support`.

## 1. Problem

Acme runs its own AI Maestro. Acme wants its agents to run on Acme's own Claude subscription ("way A": the company signs in, and the token goes to the agent). Today this takes two steps by hand:

1. Store the token in the host vault: `aim-secret set` at the machine, or the answer to a secret request (`POST /api/agents/:id/secret-requests/:rid`, F033). Since PR #1187 an answer only adds a vault entry and never replaces one (`answerSecretRequest`, `services/agent-secret-requests-service.ts`), because that route has no caller identity.
2. Point the agent at the entry: `PATCH /api/agents/:id` with `{ credential: { kind: 'oauth-token', secret: '<name>' } }` (`parseCredential`, `lib/agent-credential.ts`). At the next launch `scripts/aim-launch.sh` reads the entry and sets `CLAUDE_CODE_OAUTH_TOKEN`.

A token expires or is revoked, and then it must be replaced. Step 1 cannot replace an entry through the API. Step 2 has no caller check beyond the policy rules. So the company has no safe single call for "this agent now uses this token".

## 2. Goals

1. One call writes or replaces one agent's own `oauth-token` vault entry and points the agent at it.
2. The call never wakes, restarts or messages the agent. The token takes effect at the agent's next launch.
3. The call never returns the value, never logs it, never puts it in an error.
4. Only the company machine of the agent's own company can make the call (section 4.2).
5. One audit line names the agent and the vault entry, never the value.

## 3. Non-goals

1. **No general authentication.** AI Maestro has none by design; the network is the trust boundary (CLAUDE.md, `docs/SPEC-SECURITY-POSTURE.md`). This spec adds a check to one route only.
2. No other credential kinds. `api-key`, `gateway` and `config-dir` keep using the two steps. They can use this route later if wanted.
3. No sign-in flow. Getting the token (for example with `claude setup-token`) happens on the company machine. This route only receives it.
4. No remote agents. A remote agent runs in its own machine with its own credential, placed by its platform (F159). The route refuses one (400).
5. No change to the existing `PATCH /api/agents/:id` credential path or to secret requests.

## 4. Design

### 4.1 The route

`PUT /api/agents/:id/credential`. It sits on the resource that `GET /api/agents/:id/credential` already reads (`getCredentialStatus`). GET shows which account the agent uses; PUT sets it. PUT replaces the whole thing, which is what a sign-in does.

The service function is `setSignInCredential(agentId, body, caller)` in `services/agents-core-service.ts`, next to `getCredentialStatus`. It does, in order:

1. **Caller check** (4.2): the `x-aimaestro-credential-ok` header and not an agent session. Refused: 403. Nothing else runs.
2. **Agent check.** The agent must be in this host's registry and live on this host. Not found: 404. On another host: 400 `invalid_state`, with that host's id in `details.host`. The route does not forward the token to a peer: the company machine calls the host that owns the agent. Forwarding would send the secret over one more hop for no gain. A remote agent: 400.
3. **Body check.** `token` is a string of 6 to 4096 characters (the vault minimum is `MIN_SECRET_LENGTH`). `account` is optional, one line, up to 120 characters (the same rule as `parseCredential`). Any other field: 400.
4. **Policy.** The service always runs `governanceCheck('secret.grant', agentParty(agent), { kind: 'person' })` (F128; the function takes a `PolicyParty`, and the caller here is a person's device, not an agent). It runs even when the name is already the agent's credential: replacing the value is the change that matters, so `grantedNames` being empty is no reason to skip it. An `ask` rule creates a quarantine entry and refuses now; after approval, the company machine sends the same call again. The token is never stored in the quarantine entry (`holdForApproval` is called without a held payload).
5. **Write the vault entry.** The name is fixed for each agent: `SIGNIN_<agent id in upper case, no dashes>`, for example `SIGNIN_8D0C1F5E11114A2B9C3D000000000001` (39 characters). The service checks it with `assertSecretName` (`^[A-Z][A-Z0-9_]{0,63}$`); an agent id that does not fit gets 400. `setSecret(name, token)` (`lib/secret-vault.mjs`) writes it. If the entry exists, it is replaced.
6. **Point the agent at it.** The credential `{ kind: 'oauth-token', secret: name, account?, fallback? }` goes through `parseCredential` and is saved as `updateAgentById` saves it. The `fallback` list (F128) holds entries of the same kind, so it is kept (minus this name) only when the previous kind was `oauth-token`; otherwise it is dropped.
7. **Audit line** (4.4).
8. **Answer** (5.1).

Nothing in these steps calls a wake, a restart, a pane, a message or a notification. A test checks that (section 8).

### 4.2 Who may call: the company machine

"The company machine" is a device that holds this host's F058 access token. One host serves one company (one organization per host), so the host's token is the company's credential. Be clear about who holds it today: the company's admin machine or the platform that manages the host, every mesh peer (the `token` field in `hosts.json`, sent by `hostAuthHeaders`), every phone paired through `/access/pair` (the pairing returns the token itself), and every browser where someone typed it. By F058's design these are all the company's own devices. "Only the company machine" means "only a holder of the company's token", not one named computer.

**The rule:** the request must have passed the F058 gate with a credential, not by position. server.mjs already knows how a request passed the gate (`MESH_OK_WHY`: `bearer`, `cookie`, `verifier` or `loopback`). It sets a new internal header, `x-aimaestro-credential-ok`, when the gate is on, the request passed with `bearer`, `cookie` or `verifier`, and `tokenTransportSafe(req)` is true. The header is added to the default list of `stripInternalHeaders`, so a client cannot send it. The route answers 403 `forbidden` without it.

So the check lives in server.mjs, where the gate's transport rule and its wrong-token slow-down already run, and the route only reads one header. It works the same for Next and the headless router.

- **No token on the host** (gate off): the header is never set, and the route answers 403: "Company sign-in needs an access token on this host (F058)." A host turns company sign-in on by setting a token.
- **Loopback does not count.** Every agent on the host comes from loopback, and the gate lets loopback pass by default.
- **The cookie counts.** The dashboard sends it. A page on another site cannot use it here: the route accepts only `Content-Type: application/json`, so a cross-site request needs a CORS preflight, and the server grants none.
- **AMP API keys and remote agent tokens do not count.** They identify agents, and an agent must not set credentials.
- **An identified agent session is refused** even with a credential. The route is added to the protected paths (`PROTECTED` in `lib/caller-identity.ts`), so server.mjs resolves the caller; `kind: 'agent'` gets 403. Agents on one host can read the token file (B021), so this stops an agent that calls the route by mistake, not a hostile one.

**Why a credential here.** The security model says the network is the trust boundary, and most routes have no check. Replacing an agent's subscription token is different: it sends all of that agent's model traffic (prompts, code, files it reads) to whichever account owns the new token. A device that can do it can make an agent work for, and report to, an account it controls. That is an exfiltration path, not only a settings change.

**The same path exists today, so it is closed in the same change.** Without this spec, a device on the network can already do it in three anonymous calls: ask for a secret (`POST /api/agents/:id/secret-requests`), answer it with its own token under a new name (`POST .../secret-requests/:rid`; it cannot overwrite, but a new name works), then point the agent at that name (`PATCH /api/agents/:id { credential }`, `updateAgentById`). A check on PUT alone would be theatre. So, on a host with a token, `updateAgentById` asks for the same header when a credential change grants a new vault name (`grantedNames(before, after)` is not empty, the place where it already runs the `secret.grant` check). Storing a value through a secret request stays open: a stored name the agent is not pointed at does nothing. On a host with no token nothing changes: there the network is the boundary, as CLAUDE.md says, and the operator has chosen that.

- **The F058 token: chosen.** It exists, it is one per host, peers already use it, and AMP 06a names a shared mesh token as a valid mesh credential. No new secret, no new storage, no new rotation process.
- **A host key signature: not chosen now.** The mesh has no host-to-host signing today: `hosts.json` holds only F058 tokens for peers. The host's provider key (`lib/provider-key.ts`) signs AMP provider notices and federation requests, and other hosts find it through discovery (`/.well-known/agent-messaging.json`), which does not work for `.aimaestro.local` names. A pinned-key scheme would be a new credential system for one route. If AMP adds per-host keys for mesh authentication, the header can accept them too.
- **A separate sign-in token: not chosen now** (open question 1). It would narrow the holders to the company machine alone, at the cost of a second secret.

### 4.3 Replacement and rotation

- **Same entry every time.** A new token for the same agent replaces the value in `SIGNIN_<id>`. There is no old entry left to clean up, and no window with two valid names.
- **The agent's earlier entry is not touched.** If the agent pointed at another name before (for example `ACME_TEAM_TOKEN`, which other agents may share), the route leaves that entry in the vault. Deleting or changing it could break other agents. The answer reports it as `previous`.
- **A running session keeps the old token.** Claude Code read the token at launch. The new token takes effect at the next launch: a wake, a restart, or the next hibernate-and-wake. The answer says `takesEffect: "next launch"`. The company machine restarts the agent itself if it wants the change now (`POST /api/agents/:id/restart`), as a separate call.
- **Revoking the old token** at Anthropic is the company's job. The route cannot do it.
- **Two calls at the same time** for one agent: the vault write and the registry write run under a per-agent lock (the pattern of `withRotationLock` in `rotateRemoteTokens`), so the last call wins for both.

### 4.4 Audit

One line in the policy decision log (`~/.aimaestro/policy/decisions.jsonl`, `logPolicyDecision` in `lib/policy.ts`), which already records governance actions:

```json
{ "at": "2026-12-13T18:00:00Z", "host": "host-a", "action": "secret.grant", "from": "person", "to": "agent:support@host-a",
  "effect": "allow", "note": "company sign-in (bearer): SIGNIN_8D0C... replaced (was ACME_TEAM_TOKEN), account alice@acme.example" }
```

It names the agent, the vault entry, the previous entry and the account label. It never contains the token. The server log gets one line with the same facts. A refused call is logged too (caller refused, policy refused), without the body.

When the audit trail (F066) is built, this event goes there too.

### 4.5 Known risk: Anthropic's terms

A product that stores Claude.ai subscription tokens and starts agents with them may conflict with Anthropic's terms for consumer subscriptions. Way A is the operator's explicit choice: the company signs in with its own account and gives the token to its own agents on its own host. AI Maestro already supports `oauth-token` credentials (#65); this route only makes setting one safer. The risk is the operator's to judge. The route's documentation and the change note say so. It is a known risk, not a blocker for this spec.

## 5. API

### 5.1 `PUT /api/agents/:id/credential`

Request:

```http
PUT /api/agents/8d0c1f5e-1111-4a2b-9c3d-000000000001/credential
Authorization: Bearer <this host's access token>   (or the dashboard's access cookie)
Content-Type: application/json

{ "token": "<subscription token>", "account": "alice@acme.example" }
```

Response 200:

```json
{
  "agentId": "8d0c1f5e-1111-4a2b-9c3d-000000000001",
  "credential": { "kind": "oauth-token", "secret": "SIGNIN_8D0C1F5E11114A2B9C3D000000000001", "account": "alice@acme.example" },
  "replaced": true,
  "previous": "ACME_TEAM_TOKEN",
  "takesEffect": "next launch"
}
```

`replaced` is true when `SIGNIN_<id>` already had a value. `previous` is the vault name the agent used before, or null. The response never contains the token.

Errors:

| Status | `error` | When |
|---|---|---|
| 400 | `missing_field` / `invalid_field` / `invalid_request` | No `token`, a bad `account`, an unknown field, a remote agent |
| 401 | (the gate's answer) | A wrong token: the F058 gate refuses it before the route runs |
| 403 | `forbidden` | No access token on this host; the request passed the gate by loopback only, or by an AMP key or agent token; an agent session; an unsafe transport |
| 403 | `forbidden` with `details.ruleIds` | `secret.grant` refused by a rule (the existing `policyDeniedResult`, `lib/policy.ts`) |
| 404 | `not_found` | No such agent |
| 400 | `invalid_state` | The agent lives on another host (`details.host`) |
| 429 | (the gate's answer) | Repeated wrong tokens from one address: the F058 slow-down (`FAILS_BEFORE_DELAY` in `FAIL_WINDOW_MS`) |
| 400 | `invalid_request` | The vault could not store it (the `VaultError` message, passed through `redactSecrets`, as `answerSecretRequest` does) |

If the vault write fails, the registry is not changed. If the registry write fails after the vault write, the answer is 500 and the vault entry stays (it is harmless: nothing points at it, and the next call replaces it).

### 5.2 Headless router

`services/headless-router.ts` gets `PUT /api/agents/:id/credential`, next to its GET, calling the same `setSignInCredential` with `callerFromHeaders(req.headers)` and the headers. `tests/route-parity.test.ts` covers it.

### 5.3 Documentation

`docs/api/ROUTES.md` and the OpenAPI files get the route, with the credential requirement and the terms note (4.5).

## 6. Security considerations

1. **Exfiltration is the threat** (4.2). The credential check, without loopback, on this route and on the PATCH step that points an agent at a new name, is what stops a device on the network from moving an agent to its own account. It holds only on a host with a token; on a host without one the network is the boundary, as today.
2. **The value is handled once.** It goes from the request body to `setSecret`, which hands it to the OS keychain on stdin. It is not logged, not echoed, not stored in a request record or a quarantine entry, not sent to the agent. Error messages pass through `redactSecrets`.
3. **Agents on the same host are not isolated** (B021). An agent can read `~/.aimaestro/access-token` and the vault backend. Refusing agent sessions prevents mistakes, not a hostile agent. This is the same limit as every other protected route.
4. **Setting a token changes the host.** The gate is on once a token is set, so a host that turns on company sign-in also closes the rest of the API to callers without the token (loopback still passes by default). The operator should know that (open question 1).
5. **The PATCH path changes on token hosts.** On a host with a token, `PATCH /api/agents/:id { credential }` that grants a new vault name needs the same credential (4.2). Dashboard users have the cookie, so the dashboard keeps working. Scripts that set credentials from loopback on such a host must send the Bearer. This is the one behaviour change outside the new route; the change note names it.

## 7. Failure modes

| Failure | What happens |
|---|---|
| No access token on the host | 403 with the reason. The operator sets one (`~/.aimaestro/access-token`). |
| Wrong token, repeated | 403, then 429 from the F058 slow-down. |
| Vault locked or unavailable (keychain) | 400 with the vault's message; registry unchanged. |
| Agent running during the call | Keeps the old token until its next launch. |
| New token is invalid | The next launch fails to sign in. The credential check (`credentialCheck`) and the Doctor show it. The company sends a new token. |
| Policy says `ask` | 403 with the quarantine id; the value is not kept; the company calls again after approval. |
| Two hosts claim the agent | 400 `invalid_state` from the one that does not own it. |

## 8. Tests

`tests/company-sign-in.test.ts` (service, with a fake vault as in `rotateRemoteTokens` tests):

- No access token configured: 403, the vault is not called.
- No credential header (gate off, or passed by loopback, AMP key or agent token): 403, the vault is not called.
- server.mjs: the header is set for `bearer`, `cookie` and `verifier` with a safe transport, never for `loopback`, never with an unsafe transport, and a client-sent copy is stripped.
- An agent session caller with the header: 403.
- PATCH on a token host: a credential change that grants a new name without the header: 403; with it: saved; a change that grants no new name: no header needed. On a host with no token: unchanged.
- With the header: the vault gets `SIGNIN_<id>` with the token; the agent's credential is `oauth-token` with that name; the answer has no token (search the JSON for the value).
- Second call with another token: `replaced: true`, same name, new value.
- Agent pointed at `ACME_TEAM_TOKEN` before: that entry is not deleted or changed; `previous` names it; `fallback` is kept.
- No wake, restart, message or notification function is called (spies on `runWakeChain`, the restart service and the message send).
- One decision log line with the vault name and no token value.
- `secret.grant` deny rule: 403 `forbidden` with the rule id, vault not called. `ask` rule: quarantine entry created without the value.
- Remote agent: 400. Agent on another host: 400 `invalid_state` with `details.host`. Unknown agent: 404.
- Vault throws: 400, registry unchanged, message has no value.
- Headless route: same results (`tests/route-parity.test.ts` and one smoke call).

## 9. Rollout

1. Build the service, the route, the headless route, the internal header in server.mjs, the PATCH check, tests, API docs. Ships in a release. Hosts without an access token are not affected: the route refuses everything there.
2. A host that wants company sign-in sets an access token (F058) and gives it to the company machine.
3. The Doctor shows, for each agent with a `SIGNIN_` credential, when it was last set (from the decision log).

## 10. Open questions for the operator

1. **Who holds the token.** Company sign-in needs the F058 token, which turns the gate on for the whole host (loopback still passes by default) and which mesh peers, paired phones and browsers also hold. Is that set of holders acceptable, or should a separate sign-in token (for example `~/.aimaestro/sign-in-token`) narrow it to the company machine alone? The spec prefers one token; a second one is a small change.
2. **Restart on set.** The spec never restarts. Should the call accept `restart: true` to restart the agent after the write, as a convenience? It would break goal 2 only when asked.
3. **The PATCH check (4.2).** The spec closes the three-call path on token hosts. Is the behaviour change for loopback scripts on those hosts acceptable?
4. **Other kinds.** Should `api-key` and `gateway` use this route later, with `SIGNIN_<id>` names per kind?
