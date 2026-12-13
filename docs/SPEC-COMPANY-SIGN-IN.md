# Spec: company sign-in, one call that sets an agent's subscription token

**Status:** Proposed (2026-12-13), revised after the platform review. Nothing here is built. Backlog: F165. Related: #65 (credential profiles, `lib/agent-credential.ts`), F033 (secret requests), F058 (access token), F118 and F128 (`secret.grant`), F154 and F159 (remote agents), F164 and F166 (contractor specs).
**Goal:** the company machine can give one agent a Claude subscription token in one call. The token is stored where the agent launches, the agent is pointed at it, and nothing else happens.

Examples use neutral names: the company Acme, its host `host-a`, its agent `support`.

## 1. Problem

Acme runs its own AI Maestro. Acme wants its agents to run on Acme's own Claude subscription ("way A": the company signs in, and the token goes to the agent).

There are two kinds of agents:

- **An agent on the host.** It launches on `host-a`. `scripts/aim-launch.sh` reads its credential from the host vault and sets `CLAUDE_CODE_OAUTH_TOKEN` for the program.
- **A remote agent.** It runs in its own machine (for example one microVM per agent) with `agent-container/agent-server.js`. The host holds its record and the bearer it presents to the agent server (`REMOTE_AGENT_<ID>_TOKEN`, `lib/remote-agent-client.ts`). Today its credential is "placed by its platform" (F159), and the host refuses a credential for it (`createRemoteAgent`, `services/agents-core-service.ts`: "A remote agent keeps its own credentials in its machine"). On some platforms every agent is a remote agent, so this is a main case, not an edge.

Today, for an agent on the host, setting a token takes two calls by hand: store it in the vault (`aim-secret set`, or a secret request answer, which since PR #1187 only adds and never replaces), then point the agent at it (`PATCH /api/agents/:id { credential }`). For a remote agent there is no call at all. A token expires or is revoked and must be replaced, so the company needs one safe call for "this agent now uses this token", for both kinds.

## 2. Goals

1. One call writes or replaces one agent's own `oauth-token` credential and points the agent at it, for an agent on the host and for a remote agent.
2. The call never wakes, restarts or messages the agent. The token takes effect at the agent's next launch.
3. The call never returns the value, never logs it, never puts it in an error, at either end.
4. Only the company machine itself can make the call (4.2).
5. One audit line on the host names the agent and the credential entry, never the value.
6. The route takes a `kind`, so `api-key` can follow without a new route.
7. The same caller can remove the company credential (`DELETE`), so the agent goes back to Agent sign-in (4.9).

## 3. Non-goals

1. **No general authentication.** AI Maestro has none by design; the network is the trust boundary (CLAUDE.md, `docs/SPEC-SECURITY-POSTURE.md`). This spec adds a check to one route, and one check to the credential PATCH on hosts with an F058 token.
2. Only `oauth-token` in this version. `api-key` is next (open question 3). `gateway` and `config-dir` keep the current calls.
3. No sign-in flow. Getting the token (for example with `claude setup-token`) happens on the company machine. This route only receives it.
4. No restart option. A restart is a separate call (`POST /api/agents/:id/restart`). Operator decision.

## 4. Design

### 4.1 The route on the host

`PUT /api/agents/:id/credential`. It sits on the resource that `GET /api/agents/:id/credential` already reads (`getCredentialStatus`). GET shows which account the agent uses; PUT sets it.

The service function is `setSignInCredential(agentId, body, caller, headers)` in `services/agents-core-service.ts`, next to `getCredentialStatus`. In order:

1. **Caller check** (4.2). Refused: 403. Nothing else runs; the body is not parsed.
2. **Agent check.** `getAgent(id)` only (no name fallback). The agent must belong to this host: an agent on this host (tmux), or a remote agent this host manages. Not found: 404. A Docker agent (`provider: 'local-container'`): 400 `invalid_state`, "a Docker agent signs in with the credentials file mounted into its container". It never launches through `aim-launch.sh` (`services/agents-docker-service.ts` mounts `claude-credentials.json` as `~/.claude/.credentials.json`), so a vault entry would report success and never take effect. An agent of another mesh host: 400 `invalid_state` with `details.host` (the company machine calls the host that owns the agent; the token never takes an extra hop between hosts).
3. **Body check.** `kind` is `oauth-token` (the default when absent); any other kind: 400 "not supported yet". `token` is a string of 6 to 4096 characters. `account` is optional, one line, up to 120 characters (the `parseCredential` rule). Any other field: 400.
4. **Policy.** Always `governanceCheck('secret.grant', agentParty(agent), { kind: 'person' })` (F128). It runs on every call, also when the agent already uses this entry: replacing the value is the change that matters. An `ask` rule creates a quarantine entry without the value (`holdForApproval` gets no held payload) and refuses now; after approval, the company machine sends the same call again.
5. **Write and point**, under `withRotationLock(agent.id, ...)` itself (`services/agents-core-service.ts`), so a PUT never runs in the middle of a token rotation step that changes which bearer the host presents:
   - an agent on the host: 4.3;
   - a remote agent: 4.4.
6. **Audit line** (4.6).
7. **Answer** (5.1).

Nothing in these steps calls a wake, a restart, a pane, a message or a notification, on the host or on the agent machine. A test checks that.

### 4.2 Who may call: the sign-in token, on the company machine only

The operator chose a **separate sign-in token** over the F058 access token. The F058 token is held by more devices than the company machine: every mesh peer (`hosts.json` `token`), every phone paired through `/access/pair`, every browser where someone typed it. The property wanted is narrower: **only the company machine itself can set an agent's token.** Here "the company machine" is the computer that runs the company's AI Maestro host.

**Where it lives.** One entry in the host vault, `AIM_SIGNIN_TOKEN` (`lib/secret-vault.mjs`, the OS keychain or the vault's file backend). 32 random bytes, base64url, made by the host. It is never in a file of its own, never in `hosts.json`, never in an API answer, never on a screen, never in a log, never in a pairing code. No route reads or returns it. It is never copied off the machine, because nothing ever prints it.

**Reserved name.** `aim-secret` refuses `get` and `exec --use` for names that start with `AIM_SIGNIN_` unless the caller passes `--sign-in-runner`, and the aim-secret skill does not mention it. This stops an honest or prompt-injected agent on a host with local agents from using the token by following the usual pattern. It does not stop a hostile one (below).

**How it is made and rotated.** An `aim-secret` subcommand on the machine, shipped with AI Maestro: `aim-secret sign-in-token rotate`. It writes a new random value straight into the vault and prints nothing (exit code 0 on success). `aim-secret sign-in-token ensure` does the same only when `AIM_SIGNIN_TOKEN` is absent; a platform's start script runs `ensure` at first boot and never rotates on an ordinary start. There is no grace period: the old value stops at once. `execWithSecrets` reads the value once, when it starts the runner. So the runner is started once per sign-in call (`aim-secret exec --sign-in-runner --use AIM_SIGNIN_TOKEN -- <runner> <agent id>`); a long-running runner must be restarted after a rotation. `aim-secret sign-in-token off` deletes the entry, which turns company sign-in off. There is no route that makes or rotates it, so no other device can.

**How the local runner reads it.** The process on the machine that calls the route (the company's sign-in runner) gets the value only in its own environment, through the vault's existing exec helper: `aim-secret exec --sign-in-runner --use AIM_SIGNIN_TOKEN -- <runner>` (`execWithSecrets`, which also scrubs the value from the runner's output). The runner sends it in its own header, not in `Authorization`:

```http
X-AIMaestro-Sign-In: <value of AIM_SIGNIN_TOKEN>
```

A separate header, because `Authorization` may already carry the F058 token when the host has `AIMAESTRO_ACCESS_TOKEN_LOOPBACK=require`.

**How the route verifies it.** server.mjs, before Next and before the headless router, so both get the same verdict:

0. On every request, from any source and on any path, server.mjs removes `X-AIMaestro-Sign-In` from `headers` and `rawHeaders` after it has read it (`stripInternalHeaders`), and removes any client-sent `x-aimaestro-sign-in-ok`. The value never reaches Next, a route, a log or an error.
1. The request is `PUT` or `DELETE /api/agents/:id/credential`, the header is present, and the request comes from this machine: a loopback address and no `X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `CF-Connecting-IP`, `True-Client-IP` or `X-Client-IP` header. Only then is the vault read (on macOS each read is a keychain subprocess). The loopback rule is defence in depth, not the secret: a TCP forwarder (`ssh -L`, socat, a port forward) arrives as loopback with no header. **The token is the secret.**
2. The vault has `AIM_SIGNIN_TOKEN`, and the header matches it (`sameToken`, constant time). The value is read once per request and not cached. A vault that cannot be read (for example a keychain not available to the server's process) gives 503, not 403.
3. Then server.mjs sets the internal header `x-aimaestro-sign-in-ok` (added to the default list of `stripInternalHeaders`).
4. Wrong values are counted like F058 wrong tokens (`FAILS_BEFORE_DELAY` in `FAIL_WINDOW_MS`) and then slowed down (429). Every local process shares 127.0.0.1, so a local process sending wrong values can slow the runner down too; the token's 32 random bytes, not the counter, are what stop guessing.

The route answers 403 `forbidden` without `x-aimaestro-sign-in-ok`. It also refuses an identified agent session (`kind: 'agent'`; the route is added to `PROTECTED` in `lib/caller-identity.ts`, so server.mjs resolves the caller).

**F058 stays the transport gate.** When the F058 gate is on, the request must pass it first, as every request does; from loopback it passes by default. The sign-in token is checked on top of it, not instead of it.

**What this does and does not protect against.**

- A device on the network cannot use the route: it is not on loopback, and it never sees the token.
- A mesh peer, a phone or a browser with the F058 token cannot use it either.
- A process on the company machine that can read the vault can. On a platform where every agent is remote, no agent runs on the host machine, so that is only the company's own software. On a host with local agents, those agents run as the same OS user (B021): a hostile one can read the vault backend directly, or start a detached process that the agent-session check sees as anonymous. The reserved-name rule stops only honest and prompt-injected agents. On such a host the property holds against the network, not against its own agents.

**Why not a host key signature.** The mesh has no host-to-host signing today, and the host's provider key (`lib/provider-key.ts`) is found by DNS discovery, which `.aimaestro.local` names cannot use. Loopback plus a vault entry gives the "only this machine" property with existing parts.

### 4.3 An agent on the host

- **The vault entry** is fixed for each agent and kind: `SIGNIN_<agent id in upper case, no dashes>_OAUTH`, for example `SIGNIN_8D0C1F5E11114A2B9C3D000000000001_OAUTH` (45 characters). It is checked with `assertSecretName`; an id that does not fit gets 400. `setSecret` writes it; an existing value is replaced. A future `api-key` kind uses `_APIKEY`.
- **The pointer:** the credential `{ kind: 'oauth-token', secret: <name>, account?, fallback? }` goes through `parseCredential` and is saved as `updateAgentById` saves it. The F128 `fallback` list holds entries of the same kind, so it is kept (minus this name) only when the previous kind was `oauth-token`.
- **The previous entry is not touched.** If the agent pointed at another name (for example `ACME_TEAM_TOKEN`, which other agents may share), that entry stays in the vault. The answer reports it as `previous`.
- If the vault write fails, the registry is not changed (400 with the vault's message, through `redactSecrets`). If the registry write fails after it, 500, and the entry stays; nothing points at it, and the next call replaces it.

### 4.4 A remote agent: the host forwards to the agent server

The host does not store a remote agent's token. It forwards the call to the agent's own agent server, which stores it on the agent's machine, where the program launches.

**Host side.** `remoteClientFor(agent)` (`lib/remote-agent-client.ts`) sends:

```http
PUT <apiUrl>/api/credential
Authorization: Bearer <value of REMOTE_AGENT_<ID>_TOKEN>
Content-Type: application/json

{ "kind": "oauth-token", "token": "<value>", "account": "alice@acme.example" }
```

- The client already holds this bearer, reads it from the vault by a name derived from the agent id, and sends it only to the agent's validated `apiUrl`. `validateRemoteDeployment` allows plain http to private (RFC 1918) addresses; a subscription token must not cross a LAN in the clear, so this call also needs `tokenSafeUrl(apiUrl)` (https, loopback or Tailscale, the F058 rule). Otherwise 400 `invalid_state`, "the agent's address must be https or Tailscale for a credential". The client's `call` takes `PUT` as well as GET and POST (a one-line type change).
- During a token rotation (F154) the client presents whichever token the agent accepts now (`presentedTokenSecret`), as for every other call.
- Timeout 10 s (`DEFAULT_TIMEOUT_MS`), answer capped (`RESPONSE_CAPS.other`). The host does not retry: a retry would mean keeping the value. On a failure the answer is 502 `remote_unavailable` with no value, and the company machine calls again.
- The host keeps no copy of the value. It records only names on the agent's record: `deployment.cloud.credential = { kind: 'oauth-token', account?, setAt }`. `getCredentialStatus` reads it for remote agents (today it reads only `agent.credential`). `credentialCheck` cannot test a token on the agent machine, so for a remote agent the status says "set at <time>, not checked by the host".

**Agent server side.** A new route in `agent-container/agent-server.js`: `PUT /api/credential`.

- **Caller.** It needs `Authorization: Bearer <AGENT_TOKEN>` always, also from loopback: the host is the only intended caller. This is not protection from the agent. The agent server and the pane run as the same OS user (`agent-container/Dockerfile`, `USER claude`), so the agent can read the agent server's environment (`/proc/<pid>/environ`), `AGENT_TOKEN_FILE`, and the credential file itself. **The agent machine is one trust domain**, the agent-machine twin of B021: the agent can always change its own credential there. What it cannot do is reach another agent's machine. An agent server with no `AGENT_TOKEN` configured refuses the route.
- **Body.** The same checks as the host (`kind`, `token`, `account`, no other field). The agent server checks again; it does not trust the host's checks.
- **Storage.** `~/.aimaestro/credentials/oauth-token` (folder mode 700, file mode 600, written atomically: a temp file and a rename), next to `agent-program.json` and outside the agent's working folder. The account label goes in `~/.aimaestro/credentials/oauth-token.json` (`{ account, setAt }`, no value). An existing value is replaced. The machine has one agent, so the file is that agent's alone.
- **Launch.** The program is typed into the pane, so a value can never be on the start line. When the credential file exists, `startLine` puts `aim-launch-file oauth-token ~/.aimaestro/credentials/oauth-token --` in front of the program, after `ENV_UNSET` and the identity assignments. The launcher is a `sh` script shipped in the image (the counterpart of `scripts/aim-launch.sh`): it reads the file into `CLAUDE_CODE_OAUTH_TOKEN` with `export` inside the script and `exec`s the program, so the value is never in any process's argv (unlike the MCP `tokens` pattern, which passes values through `env` arguments) and `pane_current_command` shows the program, not a wrapper. It is never put in the tmux environment. The `AI_TOOL` fallback start line (`${UNSET_LINE} && ${cfg.aiTool}`) goes through the same launcher when the file exists. Without the file, start lines are unchanged, so a platform that places credentials its own way is not affected.
- **No side effects.** The route does not touch tmux, does not wake, does not restart, does not type. The running program keeps its old token until its next start.
- **Answer.** `{ "kind": "oauth-token", "replaced": true, "setAt": "...", "takesEffect": "next launch" }`. Never the value.
- **Logs.** One line, `credential oauth-token set (replaced) by host`, never the value, never the account.

The same rules hold at both ends: no wake, no value returned or logged, the host writes the audit line (4.6).

### 4.5 Replacement and rotation

- **Same entry every time** (`SIGNIN_<id>_OAUTH` on the host, `credentials/oauth-token` on the agent machine). No old entry is left to clean up.
- **A running session keeps the old token.** The new one takes effect at the next launch. The answer says `takesEffect: "next launch"`. The company machine calls restart itself if it wants the change now.
- **Revoking the old token** at Anthropic is the company's job.
- **Two calls at the same time** for one agent: the per-agent lock on the host makes the last call win at both ends.

### 4.6 Audit

One line in the policy decision log (`~/.aimaestro/policy/decisions.jsonl`, `logPolicyDecision`), which already records governance actions:

```json
{ "at": "2026-12-13T18:00:00Z", "host": "host-a", "action": "secret.grant", "from": "person", "to": "agent:support@host-a",
  "effect": "allow", "note": "company sign-in: oauth-token -> SIGNIN_8D0C..._OAUTH replaced (was ACME_TEAM_TOKEN), account alice@acme.example" }
```

For a remote agent the note names the agent machine's entry: `oauth-token -> agent machine credentials/oauth-token (replaced)`. Refused calls are logged too (caller refused, policy refused, agent server refused), without the body. When the audit trail (F066) is built, this event goes there too.

### 4.7 The credential PATCH on hosts with an F058 token

Without this spec, a device on the network can move an agent on the host to its own account in three anonymous calls: ask for a secret (`POST /api/agents/:id/secret-requests`), answer it with its own token under a new name, point the agent at that name (`PATCH /api/agents/:id { credential }`). The operator accepted closing it on hosts with an F058 token: there, `updateAgentById` asks for an F058 credential when a credential change grants a new vault name (`grantedNames(before, after)` is not empty, where it already runs the `secret.grant` check).

- server.mjs computes this apart from the gate's verdict, because the gate answers `loopback` before it looks at any credential. It sets `x-aimaestro-credential-ok` when the request presents a Bearer or cookie that `accessGate.accepts()` takes, over a safe transport (`tokenTransportSafe`), whether or not it comes from loopback. It is stripped from client requests. A request with `x-aimaestro-sign-in-ok` also counts.
- A remote browser has the cookie and keeps working. A loopback script must send the F058 Bearer. The dashboard opened at `http://localhost:23000` on the host has no cookie (loopback passes without one): when the PATCH answers 403 for this reason, the credential form asks for the access token once and keeps it as the cookie (the `/access` page flow). Open question 4.
- On a host with no F058 token nothing changes: the network is the boundary there.
- Storing a value through a secret request stays open: a stored name nobody points at does nothing.

### 4.8 Known risk: Anthropic's terms

A product that stores Claude.ai subscription tokens and starts agents with them may conflict with Anthropic's terms for consumer subscriptions. Way A is the operator's explicit choice: the company signs in with its own account and gives the token to its own agents. AI Maestro already supports `oauth-token` credentials (#65); this route makes setting one safer. The risk is the operator's to judge. The route's documentation and the change note say so. It is a known risk, not a blocker for this spec.

### 4.9 Removing the company credential: `DELETE`

A company may switch an agent from Company sign-in back to Agent sign-in (the agent's own `/login` in Claude Code). `CLAUDE_CODE_OAUTH_TOKEN` takes precedence over a `/login`, so the company credential must be removed for that to work. `DELETE /api/agents/:id/credential` does it.

- **Caller:** the same check as PUT (4.2): the sign-in verdict from server.mjs, no agent session. server.mjs computes the verdict for `DELETE` on this path as it does for `PUT`.
- **Policy:** none. Removing a credential gives the agent no vault name, so it is not `secret.grant`.
- **Agent on the host:** the service deletes the vault entry `SIGNIN_<id>_<KIND>` (`deleteSecret`), and when the agent's credential points at that entry it sets the credential to null: the host's own login (`host-login`), the default. It does not go back to an earlier entry: the host does not keep one, and restoring a shared entry by guess is worse than a known default. When the agent points at another entry (for example `ACME_TEAM_TOKEN`, set by someone else), that pointer is left as it is and only the `SIGNIN_` entry is removed.
- **Remote agent:** the host forwards `DELETE <apiUrl>/api/credential?kind=oauth-token` with its bearer (same transport and lock rules as 4.4). The agent server removes `credentials/oauth-token` and its `.json`. The next start line has no launcher, so Claude Code uses its own `/login` on that machine. The host clears `deployment.cloud.credential`.
- **Idempotent:** removing what is not there answers 200 with `removed: false`.
- **No side effects:** no wake, no restart. The answer says `takesEffect: "next launch"`; a running session keeps the token it started with.
- **Audit:** one decision log line, `company sign-in removed: oauth-token SIGNIN_..._OAUTH` (or `agent machine credentials/oauth-token`), `removed: true|false`.

**Security model.** DELETE uses the same caller check as PUT, carries no value, and grants nothing, so the model does not change. One thing to know: for an agent on the host, removing the credential moves it to the host's own login, which may be the operator's personal account (the #65 incident). The answer and the audit line say `now: "host-login"` so the company sees it. A remote agent falls back to its own machine's `/login`, which is the intended Agent sign-in.

## 5. API

### 5.1 `PUT /api/agents/:id/credential` (host)

```http
PUT /api/agents/8d0c1f5e-1111-4a2b-9c3d-000000000001/credential
X-AIMaestro-Sign-In: <value of AIM_SIGNIN_TOKEN>
Content-Type: application/json

{ "kind": "oauth-token", "token": "<subscription token>", "account": "alice@acme.example" }
```

Response 200, agent on the host:

```json
{
  "agentId": "8d0c1f5e-1111-4a2b-9c3d-000000000001",
  "where": "host",
  "credential": { "kind": "oauth-token", "secret": "SIGNIN_8D0C1F5E11114A2B9C3D000000000001_OAUTH", "account": "alice@acme.example" },
  "replaced": true,
  "previous": "ACME_TEAM_TOKEN",
  "takesEffect": "next launch"
}
```

Response 200, remote agent: the same with `"where": "agent-machine"`, `"credential": { "kind": "oauth-token", "account": "alice@acme.example" }`, `replaced` from the agent server, and no `previous`.

Errors:

| Status | `error` | When |
|---|---|---|
| 400 | `missing_field` / `invalid_field` / `invalid_request` | No `token`, an unsupported `kind`, a bad `account`, an unknown field, an id that makes a bad vault name, a vault failure (its message through `redactSecrets`) |
| 400 | `invalid_state` | The agent belongs to another mesh host (`details.host`); a Docker agent; a remote agent whose address is plain http on a LAN |
| 403 | `forbidden` | No sign-in verdict (not from this machine, no `AIM_SIGNIN_TOKEN`, wrong value); an agent session |
| 503 | `service_unavailable` | The vault cannot be read by the server process |
| 403 | `forbidden` with `details.ruleIds` | `secret.grant` refused by a rule (`policyDeniedResult`) |
| 404 | `not_found` | No such agent |
| 429 | `rate_limited` | Repeated wrong sign-in values |
| 502 | `remote_unavailable` | The agent server did not answer, answered with an error, or refused the bearer (its status in `details.status`) |

`remote_unavailable` and `service_unavailable` are new codes in `services/service-errors.ts` (this host's API, not AMP).

### 5.2 `PUT /api/credential` (agent server)

Request as in 4.4. Response 200 as in 4.4. Errors: 400 (body), 401 (no or wrong `AGENT_TOKEN`, also from loopback), 403 (no `AGENT_TOKEN` configured), 500 (the file could not be written; no value in the message).

### 5.3 `DELETE /api/agents/:id/credential?kind=oauth-token` (host)

Header and caller as 5.1. `kind` is optional (default `oauth-token`). Response 200:

```json
{ "agentId": "8d0c1f5e-1111-4a2b-9c3d-000000000001", "where": "host", "kind": "oauth-token", "removed": true, "now": "host-login", "takesEffect": "next launch" }
```

For an agent on the host, `now` is `host-login` when its credential pointed at the `SIGNIN_` entry, else `unchanged`. For a remote agent, `where` is `agent-machine` and `now` is `agent-login`. Errors: as 5.1 without the policy and body rows (400 for an unsupported `kind`, 403, 404, 429, 502, 503).

### 5.4 `DELETE /api/credential?kind=oauth-token` (agent server)

Caller as 5.2. Response 200 `{ "kind": "oauth-token", "removed": true, "takesEffect": "next launch" }`; `removed: false` when there was no file. Errors: 401, 403, 500 (the file could not be removed).

### 5.5 Headless router and docs

`services/headless-router.ts` gets `PUT` and `DELETE /api/agents/:id/credential` calling the same `setSignInCredential` and `removeSignInCredential`; `tests/route-parity.test.ts` covers it. `docs/api/ROUTES.md`, the OpenAPI files and `agent-container/README.md` get the routes, the sign-in token and the terms note.

## 6. Security considerations

1. **Exfiltration is the threat.** Replacing an agent's token sends all of its model traffic to whichever account owns the new token. Only the company machine can do it through this route (4.2), and on F058 hosts the PATCH path is closed too (4.7).
2. **The sign-in token never leaves the machine.** It is made in the vault, read only by `aim-secret exec` into one process, sent only on loopback, and stripped by server.mjs before any route sees it.
3. **The value is handled once at each end.** Host: request body to `setSecret`, or to the agent server over the validated endpoint. Agent server: request body to a mode 600 file. Never logged, echoed, stored in a request record or a quarantine entry, or put on a start line. Errors pass through `redactSecrets`.
4. **An agent can change only its own credential.** On the host, agent sessions are refused, the sign-in token is in no agent's environment, and `aim-secret` refuses its name to agents that follow the usual pattern. On an agent machine the agent and the agent server are one trust domain, so the agent can change that machine's credential; it cannot reach another agent's machine.
5. **The host's bearer to the agent is the trust between them.** A party that has `REMOTE_AGENT_<ID>_TOKEN` can set that agent's credential directly at the agent server. That bearer can already type into the agent's pane, so this adds no new power to it.
6. **Agents on one host are not isolated** (B021). On a host with local agents, they can read the vault, so the sign-in property holds against the network only (4.2).

## 7. Failure modes

| Failure | What happens |
|---|---|
| No `AIM_SIGNIN_TOKEN` in the vault | 403. The operator runs `aim-secret sign-in-token ensure` on the machine. |
| Vault cannot be read by the server process | 503, "the vault is not available to the server". |
| Remote agent at a plain-http LAN address | 400 `invalid_state`; the operator moves it to https or Tailscale. |
| Docker agent | 400 `invalid_state` (step 2). |
| Call from another machine, or through a tunnel | 403, even with the right value. |
| Vault locked | 400 with the vault's message; nothing changed. |
| Agent server down or slow | 502 `remote_unavailable`; nothing stored on the host; the company calls again. |
| Agent server older than this spec | It answers 404 for `PUT /api/credential`: 502 with `details.status: 404`, "the agent machine needs a newer agent server". |
| Remote agent mid-rotation (F154) | The client presents the token the agent accepts, as for every call. |
| Agent running during the call | Keeps the old token until its next launch. |
| New token invalid | The next launch fails to sign in. For an agent on the host, `credentialCheck` and the Doctor show it; for a remote agent, the agent's status shows the failed start. |
| Policy says `ask` | 403 with the quarantine id; the value is not kept. |

## 8. Tests

Host, `tests/company-sign-in.test.ts` (fake vault and fake fetch):

- server.mjs verdict: set only for loopback with no forwarded header and the right value; not for a wrong value, a missing vault entry, a forwarded header or a non-loopback address; the `X-AIMaestro-Sign-In` header and any client-sent `x-aimaestro-sign-in-ok` are stripped; wrong values count toward 429.
- No verdict: 403, nothing called. An agent session with a verdict: 403.
- Agent on the host: `SIGNIN_<id>_OAUTH` written, credential pointed, fallback kept only for a previous `oauth-token`, previous entry untouched, answer and log lines without the value.
- Remote agent: one `PUT /api/credential` to the stored `apiUrl` with the agent bearer and the body; no host vault write of the value; record gets names only; agent server error or timeout: 502, nothing stored, no retry.
- No wake, restart, message or notification is called (spies).
- `secret.grant` deny: 403; ask: quarantine entry without the value; both before any write or forward.
- Unsupported `kind`: 400. Agent of another host: 400 `invalid_state`. Unknown: 404.
- PATCH on an F058 host (4.7): grant without the header 403; loopback with a valid Bearer: saved; loopback with none: 403; a remote browser with the cookie: saved; no grant, no header needed; a host with no token, unchanged.
- `X-AIMaestro-Sign-In` is stripped on every path; the vault is read only for the PUT from loopback with the header; an unreadable vault gives 503.
- Docker agent: 400. Remote agent at a plain-http RFC 1918 address: 400, no forward. The PUT and a rotation step never interleave (`withRotationLock`).
- `aim-secret get` and `exec --use AIM_SIGNIN_TOKEN` without `--sign-in-runner`: refused. `aim-secret sign-in-token rotate` and `ensure` print nothing; `ensure` leaves an existing value unchanged.
- DELETE, agent on the host: without the verdict 403; with it, the `SIGNIN_` entry is deleted and a credential pointing at it becomes null (`now: host-login`); a credential pointing at another entry is unchanged (`now: unchanged`); a second DELETE answers `removed: false`; one audit line; no wake or restart.
- DELETE, remote agent: one `DELETE /api/credential` forward with the bearer; `deployment.cloud.credential` cleared; agent server error: 502, record unchanged.

Agent server, `agent-container/agent-server-api.test.js`:

- `PUT /api/credential` from loopback without `AGENT_TOKEN`: 401. No `AGENT_TOKEN` configured: 403. Right bearer: file written mode 600, folder 700, value not in the answer or the log.
- The next start line (and the `AI_TOOL` fallback) uses the launcher with the file path, never the value; no process's argv holds the value; the tmux environment has no `CLAUDE_CODE_OAUTH_TOKEN`; `pane_current_command` is the program. Without the file, the start lines are unchanged.
- No tmux command runs during the PUT or the DELETE.
- `DELETE /api/credential`: needs `AGENT_TOKEN` also from loopback; removes the file and its `.json`; the next start line has no launcher; a second DELETE answers `removed: false`.

## 9. Rollout

1. Host: the `aim-secret sign-in-token` subcommand, the server.mjs verdict (for PUT and DELETE), the routes and headless twins, the PATCH check, tests, docs.
2. Agent server: `PUT` and `DELETE /api/credential`, the launcher in the image, tests. Platforms rebuild the agent image; until then the host answers 502 with the reason for that agent.
3. The company runs `aim-secret sign-in-token ensure` on its host (a platform does it at first boot) and starts its runner with `aim-secret exec --sign-in-runner --use AIM_SIGNIN_TOKEN`.
4. The Doctor shows, per agent, the kind and when it was last set (from the record and the decision log).

## 10. Operator decisions (2026-12-13)

1. A separate sign-in token, only on the company machine: done (4.2).
2. No restart on set: done (non-goal 4).
3. The PATCH check on F058 hosts: accepted (4.7).
4. Other kinds later, `api-key` next: the route takes `kind` and the names carry a kind suffix.

## 11. Open questions, with the platform's recommendations

The operator still decides. A platform that runs every agent as a remote agent recommends:

1. **Sign-in token command home.** Recommendation: in AI Maestro, as an `aim-secret` subcommand that prints nothing (`aim-secret sign-in-token ensure|rotate|off`). The platform's start script runs `ensure` at first boot when `AIM_SIGNIN_TOKEN` is absent and never rotates on an ordinary start. The spec now uses this (4.2).
2. **Platforms that place credentials their own way.** Recommendation: not an issue for them. Their platform never places a Claude credential; the only sources are F165's file (Company sign-in) and Claude Code's own `/login` (Agent sign-in). Because `CLAUDE_CODE_OAUTH_TOKEN` takes precedence over a `/login`, switching from Company to Agent sign-in needs the file removed: hence `DELETE` (4.9).
3. **The localhost dashboard on F058 hosts** typing the access token once to change an agent's vault entry (4.7). Recommendation: acceptable.
4. **`api-key` on the agent machine.** It sets `ANTHROPIC_API_KEY` the same way, from `credentials/api-key`. Still to confirm before it is built.
