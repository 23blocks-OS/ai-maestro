# Per-agent MCP configuration (the hook for an integrations module)

**Status: design for review before code.** Nothing in this PR changes behaviour.

A platform built on AI Maestro wants an integrations module: a company connects its apps (Linear, Notion, Sentry,
GitHub, ...) once, and grants each app to specific agents and people. The module is a separate private repo. It runs
the OAuth client, keeps the company's tokens in the company's vault, and serves the apps' tools to agents through one
MCP gateway that it owns. This note is only the public AI Maestro part: a way to give **one agent** its own MCP
servers, applied when the agent's program starts, with a safe restart when they change.

## Goal

- An agent can have its own list of MCP servers, separate from every other agent on the same host.
- The list is harness-neutral. AI Maestro renders it for the agent's program (Claude Code, Codex, ...) at start.
- The list holds no secret. A server's token is a vault **name**; the value reaches the program only in its process
  environment at start.
- A module writes the list in-process; anything else writes it through one REST route.
- A change applies at the next start. If the agent is running, AI Maestro restarts it in the same conversation at
  its next idle moment, never in the middle of a turn.

## Non-goals

- The OAuth client, the company vault for app tokens, grants, the gateway, the meter, the catalog. All of that is the
  module's. AI Maestro never sees an app's token, scope or grant.
- Local (stdio) MCP servers. v1 accepts only remote servers over HTTP (see "Security").
- Revocation. Removing access is the gateway's job, effective on the next call. It never waits for a restart.
- A person's own connection (a person's own GitHub sign-in). This is possible later with the same list, but it is
  not designed here.

## The security levels this must keep (decided by the owner)

1. **Company connection** (OAuth client, refresh token, scopes) lives in the company vault and never leaves it.
2. **Grants** are per agent and per person. When the company adds an app, nobody gets it by default.
3. **The agent holds only the gateway URL and its own gateway token.** It never sees the app's token, its scopes or
   other agents' grants. On each call the gateway resolves agent, then grant, then company token. To revoke, the
   module deletes the grant, and the next call fails.

This hook carries only level 3: a URL and a reference to the agent's own gateway token. No app token is ever written
to an agent's machine or into an MCP config file.

## What exists today (what this builds on)

- **One launch builder.** `lib/launch-command.ts` (`launchParts`, `buildLaunchCommand`) builds the start line for
  every program kind (`lib/program-names.ts`: claude, codex, grok, copilot, pi, gemini, ...). Local wakes type the
  string into tmux. Remote wakes (F159) send `argv` and a short env list to the agent server.
- **Secrets at launch, never in a file.** `scripts/aim-launch.sh` wraps the program in `aim-secret exec --use
  VAR=<vault name>` (`lib/secret-vault.mjs`). The value is in the child's environment only. It is never typed into the
  pane and never logged. Today this runs for Claude Code credentials only (#65).
- **Remote agents keep secrets out of the pane.** `agent-container/agent-server.js` removes its own tokens
  (`AIMAESTRO_HOST_TOKEN`, `AGENT_TOKEN`, `AMP_API_KEY`) from the pane's environment. A wake's `env` takes only
  names on a fixed, non-secret list (`WAKE_ENV`, `REMOTE_WAKE_ENV`).
- **Safe restarts.** `restartAgentResuming` (`services/agents-core-service.ts`) restarts under the agent's start lock
  and resumes the same conversation (used by F128). On a remote agent, F157 restarts the saved program and holds
  while a person uses the pane (`held-person`).
- **A "set but not running yet" pattern.** A credential change shows `mismatch` ("restart it to switch") until the
  session restarts (`lib/agent-credential.ts`).
- **Modules** get a host API (`lib/module-host.mjs`). Today it has `agents.get/list/create` and `secrets.get` (only
  names the manifest declares). It has no way to set an agent's MCP servers or to store a secret.
- **Per-agent data** is the registry record (`~/.aimaestro/agents/registry.json`). The record moves with export and
  import. Per-agent files are in `~/.aimaestro/agents/<id>/`.

## Where it lives and its format

On the agent's registry record, as a new optional field `mcp`:

```json
{ "mcp": { "servers": [
  { "name": "apps-linear", "url": "https://gateway.example:23443/apps/mcp/linear",
    "auth": { "bearerSecret": "APPS_GW_3F9A2C" }, "owner": "module:integrations" }
], "updatedAt": "2026-12-12T10:00:00Z" } }
```

- `name`: 1 to 32 characters, lower-case letters, digits and dashes. Unique for the agent. It is the tool prefix
  that the program shows (`mcp__apps-linear__...` in Claude Code).
- `url`: `https://` to any host, or `http://` to loopback only (the same rule as the credential gateway URL).
- `auth.bearerSecret`: a vault name (`^[A-Z][A-Z0-9_]{0,63}$`). A value that looks like a key is refused, as
  `parseCredential` refuses one. Optional: a server that needs no token has no `auth`.
- `owner`: who wrote the entry (`module:<name>` or `api`). A writer replaces only its own entries, so a module never
  removes a server that a person added, or the reverse.
- At most 32 servers for each agent.

Why the registry and not a file in the agent's folder: the folder can be a person's git checkout, and the registry
is where agent properties live (CLAUDE.md, "Agents come first"). The record already moves with the agent.

**Rendering, at each start, per harness.** This is the only place that knows harness formats, next to `launchParts`:

- **Claude Code:** write `~/.aimaestro/agents/<id>/mcp/claude.json` (mode 0600) with
  `{"mcpServers":{"<name>":{"type":"http","url":"...","headers":{"Authorization":"Bearer ${AIM_MCP_<NAME>}"}}}}`,
  and add `--mcp-config <that file>`. The file holds a variable reference, not the token. Do not add
  `--strict-mcp-config`: the agent keeps its own servers and plugins (the AMP channel among them). Do not use
  `.mcp.json` in the project, which needs a project approval and can be committed to a repo. Do not use the user
  scope (`~/.claude.json`), which every agent on the host shares.
- **Codex:** no file. Add argv overrides `-c mcp_servers.<name>.url="..."` and
  `-c mcp_servers.<name>.bearer_token_env_var="AIM_MCP_<NAME>"`. Never write to `~/.codex/config.toml`, which the
  host shares.
- **Others:** see the table. A program that cannot take per-agent servers starts without them, and the agent card
  says so. AI Maestro never silently writes to a config file that the host shares.

## How the token reaches the program

The program gets `AIM_MCP_<NAME>` in its process environment, from the vault, at start. The value never appears in a
file, the typed line, argv, the pane's scrollback or a log.

- **Local agents (tmux and streaming):** the launcher gets one `--use AIM_MCP_<NAME>=<bearerSecret>` for each server
  on the same `aim-secret exec` that `aim-launch.sh` runs today. The launcher becomes a step for every program kind
  that has `mcp` servers, not only Claude Code with a credential. A streaming (Agent SDK) start passes the servers as
  the SDK's `mcpServers` option, with the value read from the vault in the server process.
- **Remote agents (their own machine, F159):** the wake body gets a new field, `mcp`, with the harness-neutral list.
  It holds no secret, so it can cross the wire. The agent server renders it with the same rules (a shared plain-JS
  renderer, as `REMOTE_WAKE_ENV` is shared today). The token does not travel in the wake: `env` stays secret-free
  (F159 decision 4). The machine's platform places the gateway token on the machine as it places
  `AIMAESTRO_HOST_TOKEN` today, in a file that only the agent's user can read (0600). The agent server reads that file
  in the start line (`AIM_MCP_X="$(cat <file>)" ...`), so the typed line holds only the path. F157's saved program
  stores the `mcp` list, so a crash restart keeps it.
- **Docker agents:** the same as remote. The container's agent server reads a token file that is mounted read-only.

**The agent's gateway token is its own and is not `AIMAESTRO_HOST_TOKEN`.** The customer's spec suggests that the
agent's host token authenticate it to the gateway. We recommend a separate token for each agent that only the gateway
accepts. The host token is the agent server's credential to the host (wake, input, status). The agent server keeps
it out of the pane on purpose, and a program that held it could act as its agent server. The module mints the gateway
token, keeps a hash of it, and stores the value in the host vault. It needs `host.secrets.set` for names that its
manifest declares (a prefix such as `APPS_GW_`).

## Who may write it

- **A module, in-process:** a new `host.agents.setMcpServers(agentId, servers)` and `getMcpServers(agentId)`. The
  owner is always `module:<its name>`. A module can only replace its own entries.
- **REST:** `GET`, `PUT` and `DELETE /api/agents/<id>/mcp` (`services/agent-mcp-service.ts`, returning
  `ServiceResult`). The route goes in `app/api/agents/[id]/mcp/route.ts` and in `services/headless-router.ts`,
  because worker hosts run headless. The owner is `api`.
- **Auth model:** there is no app-level authentication, by design. The network is the trust boundary. When the
  opt-in access token (F058) is on, these routes are behind it like any other route. Anyone who can reach the route
  can already type into the agent's pane, so the route adds no new power. It still never accepts a token value, so a
  caller cannot plant a secret through it, and it never reads a token value back.
- **Agents on another AI Maestro host:** the record lives on the agent's home host. A write for an agent of a peer
  host goes to that host's route (mesh, as other agent writes do). The vault entry must exist on that host. v1 covers
  agents whose home is the module's host, including the remote and Docker agents that this host drives. See open
  question 4.

## When it applies

1. **At program start, always.** Every wake, create, crash restart (F157) and fallback restart (F128) renders the
   current list. AI Maestro records the hash of what it started with (`mcpApplied`) on the record.
2. **On a change while the program runs:** the agent shows "MCP servers changed: restarts when idle", the same
   pattern as the credential `mismatch`. A small watcher restarts the agent with `restartAgentResuming` when all of
   these are true:
   - its presence is Ready (the server feed, `getActivity`) for at least 2 minutes;
   - the input box holds no text and no permission menu is open (pane readback, under `withPaneLock`);
   - no person used the pane in the last 10 minutes (`held-person` on remote agents).
   The profile also has "Restart now".
3. **Never:** in the middle of a turn, while a person is typing, or for a session that runs outside AI Maestro. An
   outside session is not ours to restart: it shows the notice only. A restart kills only the agent's own session,
   never another tmux session.
4. **Revocation never waits for this.** The gateway refuses the next call. A restart only adds new tools or removes
   the entries of tools that no longer work.

The restart is needed only when the list of servers changes. If the module uses **one gateway entry for each agent**
and the gateway lists each agent's tools itself, a grant change changes no entry. The gateway can send MCP's
`tools/list_changed` notification, and the program needs no restart at all. See open question 1.

## Support by harness

| Program | Per-agent servers | How | Token in env | v1 |
|---|---|---|---|---|
| Claude Code | yes | `--mcp-config <0600 file>`, `${VAR}` in headers | yes | yes |
| Codex | yes | `-c mcp_servers.<n>.url`, `bearer_token_env_var` | yes | yes, after a check on the current Codex version |
| Gemini CLI | likely (settings `mcpServers`, `httpUrl`, `${VAR}` in headers) | needs a per-agent settings folder | likely | later |
| Copilot CLI | likely (an extra MCP config flag) | not checked | unknown | later |
| Grok Build | unknown | unknown | unknown | no |
| Pi | none built in, as far as we know | extensions only | n/a | no |
| Aider, Cursor, OpenCode, wrappers | unknown | unknown | unknown | no |

A wrapper whose resolved kind is `claude` (for example `claude-sandboxed.sh`) gets Claude Code's rendering, the same
rule as the permission flags.

## Failure modes

- **Vault entry missing** (an agent imported from another host, or a deleted entry): the agent starts **without** that
  server. The card shows "apps-linear: token missing". The agent is never blocked from starting.
- **Program cannot take the list** (see the table): start without it, and report it on the card.
- **Gateway down or token refused:** the program shows the server as failed. That is the gateway's matter. AI Maestro
  does not retry or restart for it.
- **Never idle:** the restart waits. Nothing unsafe follows, because revocation is on the gateway.
- **Remote agent server too old for `mcp`:** the agent server reports `features` (F159). A missing `mcp-config`
  feature logs once and shows on the card. The wake still succeeds.
- **Two writers:** each one replaces only its own `owner` entries, under the registry's write lock.
- **Render file left behind:** the file holds no secret. It is rewritten at each start and removed with the agent.

## Security

- Remote HTTP servers only. A stdio server is a command line that AI Maestro would run as the agent. Over an open
  route on the local network, that is remote code execution. Out of v1.
- No token value in the registry, the route, the render file, argv, the typed line or a log. Vault names only.
- The program can read its own gateway token from its environment. That is level 3 as decided: the token opens only
  that agent's own grants at the gateway, which the module can revoke on its own.
- Tool answers are data, not instructions (prompt injection through an issue body). That is the module's and the
  agent's rules. Nothing here makes it worse.

## Tests

- Service: validation (name, URL rule, a refused key-like `bearerSecret`, the limit of 32, owner isolation).
  `GET /api/agents/<id>/mcp` returns names, never values. The headless router serves the same function.
- Renderer: Claude Code JSON and Codex argv for each server. No secret in the output. Claude Code gets no
  `--strict-mcp-config`. A kind without support adds nothing.
- Launch: the `aim-secret exec` line has one `--use` for each server, also for non-Claude kinds. The typed line holds
  no value (checked against the vault's test backend).
- Restart watcher: it restarts only at Ready plus an empty input plus no person, and never when busy, when the input
  holds text or when the session runs outside AI Maestro. All on a private tmux server, never the person's.
- Remote: the agent server renders the `mcp` from the wake, reads the token file in the start line, and refuses `mcp`
  entries with stdio or a bad URL. The remote simulation (`tests/remote-sim`) records the program's env with the
  variable set and its argv with no value. One end-to-end case on a second host or a remote agent (multi-host).

## Rollout

1. Service, route (both routers), registry field, Claude Code rendering, local launch. Without `mcp`, nothing changes.
2. Module host API (`setMcpServers`, `secrets.set` for declared names), the agent card line, the restart watcher.
3. Remote and Docker agents: the wake field, the agent server's renderer and token file. The agent server and the
   host ship this together, and `features` gates it.
4. Codex. Other harnesses when someone asks for one, each checked against its current docs first.

## Open questions for the customer's reviewer

1. **One gateway entry for each agent, or one for each app?** The customer's spec says one `claude mcp add` for each
   app. One entry for each agent, with the gateway listing that agent's tools and sending `tools/list_changed`, means
   grant changes need no restart and the config never names apps. Tool names lose the app prefix unless the gateway
   adds one. Which one does the module want? The hook supports both.
2. **A separate gateway token instead of `AIMAESTRO_HOST_TOKEN`** (recommended above). Can the platform place a second
   token file on the agent's machine at hire, and rotate it as it rotates the host token?
3. **Read-only filtering and tool listing** are on the gateway. Confirm that the module needs nothing from AI Maestro
   for them, for example the agent's role or the person who is chatting.
4. **Agents on a second AI Maestro host** of the same company: should the module run on every host, or write through
   the mesh with the token stored on that host? v1 assumes that every agent the module serves is driven by the
   module's host.
5. **Per-person grants:** when a person chats with an agent, should the gateway see who the person is (for "only
   tools that both this agent and this person may use")? That needs a per-call identity that the program does not
   send today. It is a separate design if it is needed.
6. **Restart timing:** are 2 minutes of Ready and 10 minutes without a person right for your agents? Or do you want
   only "Restart now" and the next natural wake?
