# Per-agent MCP configuration (the hook for an integrations module)

**Status: approved by the customer's reviewer (answers in "Decisions" below).** Rollout steps 1 and 2 are built
(see "Rollout").

A platform built on AI Maestro wants an integrations module: a company connects its apps (Linear, Notion, Sentry,
GitHub, ...) once, and grants each app to specific agents and people. The module is a separate private repo. It runs
the OAuth client, keeps the company's tokens in the company's vault, and serves the apps' tools to agents through one
MCP gateway that it owns. This note is only the public AI Maestro part: a way to give **one agent** its own MCP
servers, applied when the agent's program starts, with a safe restart when they change.

## Decisions (the reviewer's answers)

1. **One gateway entry for each agent.** The gateway lists that agent's tools, prefixes each tool name with its app,
   and sends MCP's `tools/list_changed` when a grant changes. A grant change needs no restart, and the config never
   names an app. The hook still accepts several entries; the module writes one.
2. **A separate gateway token for each agent, never `AIMAESTRO_HOST_TOKEN`.** The platform places a second token
   file (0600) on the agent's machine at hire, and rotates it with the host token through the same rotation path.
   The file is named in "How the token reaches the program".
3. **Read-only filtering and tool lists live in the gateway.** It needs only the agent identity that its token
   carries. AI Maestro sends nothing else.
4. **v1 serves remote agents first.** Each agent runs on its own machine (remote mode, F159), driven by the company's
   AI Maestro host. The module writes the record on the company host; the agent server on the agent's machine reads
   the token file there. The remote path is in rollout step 1. A second AI Maestro host for one company is out of v1.
5. **Per-person grants come later, in a separate design.** The person behind a call will come from the platform's
   proxy stamp, never from the program or the agent.
6. **Restart defaults** (2 minutes Ready, 10 minutes without a person, "Restart now") are configurable for each
   company. A restart never happens while a permission card or an approval is open.

## Goal

- An agent can have its own list of MCP servers, separate from every other agent on the same host.
- The list is harness-neutral. AI Maestro renders it for the agent's program (Claude Code, Codex, ...) at start.
- The list holds no secret. A server's token is a vault **name** on the host, or a token file on a remote agent's
  machine; the value reaches the program only in its process environment at start.
- A module writes the list in-process; anything else writes it through one REST route.
- A change applies at the next start. If the agent is running, AI Maestro restarts it in the same conversation at
  its next idle moment, never in the middle of a turn. With one gateway entry for each agent (decision 1) the list
  rarely changes, so the restart is rare.

## Non-goals

- The OAuth client, the company vault for app tokens, grants, the gateway, the meter, the catalog. All of that is the
  module's. AI Maestro never sees an app's token, scope or grant.
- Local (stdio) MCP servers. v1 accepts only remote servers over HTTP (see "Security").
- Revocation. Removing access is the gateway's job, effective on the next call. It never waits for a restart.
- A person's own connection, and per-person grants (decision 5).
- A second AI Maestro host for one company (decision 4).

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
  names on a fixed, non-secret list (`WAKE_ENV`, `REMOTE_WAKE_ENV`). The agent server finds its own credentials from
  its environment: a value (`AIMAESTRO_HOST_TOKEN`, `AGENT_TOKEN`, `AMP_API_KEY`) or a file named by a `*_FILE`
  variable (`AGENT_TOKEN_FILE`, `AMP_API_KEY_FILE`, `AMP_PRIVATE_KEY_FILE`), first line, under `~/.aimaestro/`.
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
  { "name": "apps", "url": "https://gateway.example:23443/mcp",
    "auth": { "bearerSecret": "APPS_GW_3F9A2C" }, "owner": "module:integrations" }
], "updatedAt": "2026-12-12T10:00:00Z" } }
```

- `name`: 1 to 32 characters, lower-case letters, digits and dashes, starting with a letter. Unique for the agent.
  It is the server name the program shows (`mcp__apps__linear_create_issue` in Claude Code, with the gateway's app
  prefix in the tool name, decision 1).
- `url`: `https://` to any host, or `http://` to loopback only (the same rule as the credential gateway URL).
- `auth.bearerSecret`: a vault name (`^[A-Z][A-Z0-9_]{0,63}$`). A value that looks like a key is refused, as
  `parseCredential` refuses one. Optional: a server that needs no token has no `auth`. On a remote agent the name is
  not used: the token comes from the token file named after the server (see below). Which names a writer may use:
  - the REST writer (`api`) only names that start with `AIM_MCP_`, vault entries made for an MCP server, so it can
    never send the agent's credential or another tool's key;
  - a module only names its manifest declares (`requires.secrets` or `optional.secrets`), the same rule as
    `host.secrets.get`;
  - sending a vault name to a URL it was not sent to before for that agent (a new name, or a known name with a new
    URL) is `secret.grant`, checked by `governanceCheck` as a new credential is. Writing the same name to the same URL
    again, or a server without `auth`, is no grant.

  **What this means by default.** With no policy rules file (`~/.aimaestro/policy.json`), the `secret.grant` check
  allows everything. So in the default configuration the fence is the `AIM_MCP_` prefix and the module's declared
  names: a REST caller can send any `AIM_MCP_*` vault entry to any https URL, as a REST caller can give an agent any
  credential today. A host that wants more adds a `secret.grant` rule.
- The agent's extra arguments (`programArgs`, which `PATCH` sets with no grant check) never carry MCP words. The
  launch builder (`launchParts`, local and remote) and the agent server (wake and saved program) drop
  `--mcp-config` and its values, `--strict-mcp-config`, a `-c` / `--config` whose value starts with `mcp_servers` (in
  the `-c v`, `-cv`, `-c=v` and `--config=v` forms) and any word that names `AIM_MCP_` (`dropMcpWords` in the shared
  renderer). Otherwise `-c mcp_servers.x.bearer_token_env_var=AIM_MCP_APPS` would send the token to another URL.
- `owner`: who wrote the entry (`module:<name>` or `api`). A writer replaces only its own entries, so a module never
  removes a server that a person added, or the reverse.
- At most 32 servers for each agent.

Why the registry and not a file in the agent's folder: the folder can be a person's git checkout, and the registry
is where agent properties live (CLAUDE.md, "Agents come first"). The record already moves with the agent.

**Rendering, at each start, per harness.** One plain-JS renderer, `lib/mcp-render.mjs`, used by the host and (as a
byte-identical copy in `agent-container/lib/`) by the agent server. It is the only place that knows harness formats:

- **Claude Code:** write `<dir>/claude.json` (mode 0600, the folder 0700) with
  `{"mcpServers":{"<name>":{"type":"http","url":"...","headers":{"Authorization":"Bearer ${AIM_MCP_<NAME>}"}}}}`,
  and add `--mcp-config <that file>`. The file holds a variable reference, not the token. `<dir>` is
  `~/.aimaestro/agents/<id>/mcp/` on the host and `~/.aimaestro/mcp/<agent id>/` on a remote agent's machine (two
  agent servers can run under one home).
  - Claude Code expands `${VAR}` in the headers of a `--mcp-config` file. With the variable **unset** it silently
    sends the literal `Bearer ${AIM_MCP_X}`. So the renderer **omits a server whose token is missing**; it never
    writes an entry whose variable will be unset.
  - `--mcp-config` takes several values and swallows a prompt that follows it. It goes last among the flags, and a
    prompt goes before it or after `--`.
  - Do not add `--strict-mcp-config`: without it the agent keeps its own servers and plugins (the AMP channel among
    them). Do not use `.mcp.json` in the project, which needs a project approval and can be committed to a repo. Do
    not use the user scope (`~/.claude.json`), which every agent on the host shares.
- **Codex:** no file. Add argv overrides `-c mcp_servers.<name>.url='...'` and
  `-c mcp_servers.<name>.bearer_token_env_var='AIM_MCP_<NAME>'` (streamable HTTP; TOML literal strings, because a
  local start is sent to tmux inside one `"..."` group and a double quote would end it). With the variable unset Codex
  marks the server unavailable and the run goes on; the renderer omits it anyway, for one rule. Never write to
  `~/.codex/config.toml`, which the host shares.
- **Others:** see the table. A program that cannot take per-agent servers starts without them, and the agent card
  says so. AI Maestro never silently writes to a config file that the host shares.

The variable name is `AIM_MCP_` and the server name in upper case with `-` as `_` (`apps-linear` → `AIM_MCP_APPS_LINEAR`).

## How the token reaches the program

The program gets `AIM_MCP_<NAME>` in its process environment at start. The value never appears in a file the
renderer writes, the typed line, argv, the pane's scrollback or a log.

- **Remote agents (their own machine, F159), the v1 case:** the wake body gets a new field, `mcp`: the
  harness-neutral list without `auth` and `owner`: name, URL, and `token: true` when the server needs a token. It holds no secret, so it can cross the wire.
  `env` stays secret-free (F159 decision 4). The agent server renders the list with the shared renderer. The token
  comes from a file that the platform places on the agent's machine at hire (decision 2):

  **`~/.aimaestro/mcp-tokens/<server name>`** (the folder 0700, each file 0600, the token on the first line), in the
  home of the user the agent server runs as. `AIMAESTRO_MCP_TOKEN_DIR` moves the folder, as `AGENT_TOKEN_FILE` moves
  the agent token. One file for each server name; with one gateway entry for each agent (decision 1) that is one
  file, for example `~/.aimaestro/mcp-tokens/apps`. The platform rewrites it when it rotates `AIMAESTRO_HOST_TOKEN`.

  **The token is bound to its URL.** Next to the token the platform writes **`<server name>.url`** with the server's
  URL on the first line. The token is the platform's, for the gateway the platform chose; the wake comes from the
  host, and whoever can reach the host's route could otherwise keep the name and point the URL at their own server.
  So the agent server leaves a server out unless `<name>.url` exists and its first line equals the wake's URL
  exactly. **For platforms:** write the URL as AI Maestro stores it, which is the normalised form (`new URL(url).href`,
  for example with the trailing `/` of `https://gw.example/`). `GET /api/agents/<id>/mcp` shows it.

  At each start the agent server checks that the token file exists, is a regular file (a symlink is refused) and is
  not empty, and warns when its mode is not 0600 (it never reads the value into the line). A trailing CR on either
  file is ignored. A server without its files is left out. The start line reads the file itself:
  `env -u ... AIM_MCP_APPS="$(head -n1 '/home/agent/.aimaestro/mcp-tokens/apps' | tr -d '\r')" claude ... --mcp-config ...`,
  so the typed line holds only the path. (`"$(...)"` works in bash, zsh and fish 3.4 or later.) A rotation applies at
  the next start: the line reads the file again. F157's saved program stores the `mcp` list, so a crash restart
  keeps it. The agent server reports the `mcp-config` feature; the host sends `mcp` only to an agent server that
  reports it.
- **Local agents (tmux on the host):** the launcher gets one `--use AIM_MCP_<NAME>=<bearerSecret>` for each server
  on the same `aim-secret exec` that `aim-launch.sh` runs today. The launcher becomes a step for every program kind
  that has `mcp` servers, not only Claude Code with a credential (a new kind `none` when the agent has no
  credential). A server whose vault entry is missing is left out at render time.
- **Later:** streaming (Agent SDK) starts pass the servers as the SDK's `mcpServers` option; Docker agents read the
  same token folder from the mounted `~/.aimaestro/agents/<id>/`.

**The agent's gateway token is its own and is not `AIMAESTRO_HOST_TOKEN`** (decision 2). The host token is the agent
server's credential to the host (wake, input, status). The agent server keeps it out of the pane on purpose, and a
program that held it could act as its agent server. The gateway token opens only that agent's grants at the gateway.

## Who may write it

- **A module, in-process:** `host.agents.setMcpServers(agentId, servers)` and `host.agents.getMcpServers(agentId)`.
  The owner is always `module:<its name>`. A module can only replace its own entries. (`host.secrets.set` for a
  local agent's vault entry comes later; the v1 remote agents use the token file.)
- **REST:** `GET`, `PUT` and `DELETE /api/agents/<id>/mcp` (`services/agent-mcp-service.ts`, returning
  `ServiceResult`). The route goes in `app/api/agents/[id]/mcp/route.ts` and in `services/headless-router.ts`,
  because worker hosts run headless. The owner is `api`.
- **Auth model:** there is no app-level authentication, by design. The network is the trust boundary. When the
  opt-in access token (F058) is on, these routes are behind it like any other route. Anyone who can reach the route
  can already type into the agent's pane, so the route adds no new power. It still never accepts a token value, so a
  caller cannot plant a secret through it, and it never reads a token value back.
- **`PATCH /api/agents/<id>`** never writes `mcp`: the field is dropped there, so the owner, name and grant checks
  above cannot be skipped.
- **Agents on another AI Maestro host:** out of v1 (decision 4). Every agent the module serves is driven by the
  module's host, locally or in remote mode.

## When it applies

1. **At program start, always.** Every wake, create, crash restart (F157) and fallback restart (F128) renders the
   current list. AI Maestro records the hash of what it started with (`mcpApplied`) on the record.
2. **On a change while the program runs:** the agent shows "MCP servers changed: restarts when idle", the same
   pattern as the credential `mismatch`. A small watcher restarts the agent with `restartAgentResuming` when all of
   these are true:
   - its presence is Ready (the server feed, `getActivity`) for at least 2 minutes;
   - the input box holds no text, and no permission menu, permission card or approval is open (pane readback under
     `withPaneLock`, and the agent's open approvals);
   - no person used the pane in the last 10 minutes (`held-person` on remote agents).
   The two times are settings for each company (decision 6). The profile also has "Restart now".
3. **Never:** in the middle of a turn, while a person is typing, while a permission card or an approval is open, or
   for a session that runs outside AI Maestro. An outside session is not ours to restart: it shows the notice only.
   A restart kills only the agent's own session, never another tmux session.
4. **Revocation never waits for this.** The gateway refuses the next call. With one gateway entry for each agent,
   a grant change reaches the program through `tools/list_changed`, with no restart.

## Support by harness

Checked with real runs on Claude Code 2.1.346 and codex-cli 0.174.0.

| Program | Per-agent servers | How | Token in env | v1 |
|---|---|---|---|---|
| Claude Code | yes | `--mcp-config <0600 file>`, `${VAR}` in headers (unset sends the literal: omit) | yes | yes |
| Codex | yes | `-c mcp_servers.<n>.url`, `bearer_token_env_var` (unset: server unavailable) | yes | yes |
| Gemini CLI | likely (settings `mcpServers`, `httpUrl`, `${VAR}` in headers) | needs a per-agent settings folder | likely | later |
| Copilot CLI | likely (an extra MCP config flag) | not checked | unknown | later |
| Grok Build | unknown | unknown | unknown | no |
| Pi | none built in, as far as we know | extensions only | n/a | no |
| Aider, Cursor, OpenCode, wrappers | unknown | unknown | unknown | no |

A wrapper whose resolved kind is `claude` (for example `claude-sandboxed.sh`) gets Claude Code's rendering, the same
rule as the permission flags. Native Windows (PowerShell panes) is later.

## Failure modes

- **Token missing** (no vault entry on the host, no token file on a remote machine): the agent starts **without**
  that server. The card shows "apps: token missing". The agent is never blocked from starting.
- **Program cannot take the list** (see the table): start without it, and report it on the card.
- **Gateway down or token refused:** the program shows the server as failed. That is the gateway's matter. AI Maestro
  does not retry or restart for it.
- **Never idle:** the restart waits. Nothing unsafe follows, because revocation is on the gateway.
- **Remote agent server too old for `mcp`:** it does not report the `mcp-config` feature. The host logs once, sends
  no `mcp`, and the card says so. The wake still succeeds.
- **Two writers:** each one replaces only its own `owner` entries, under the registry's write lock.
- **Render file left behind:** the file holds no secret. It is rewritten at each start and removed with the agent.
- **Transfer to another host:** the record moves with export and import, and `mcp` moves with it: vault **names**,
  not values. On the target host a name can mean another secret. So the import checks each entry again as a REST
  write: it keeps an entry only when it is valid and has no token or an `AIM_MCP_*` vault name, makes its owner
  `api`, and drops the rest with a warning (a module's declared names mean nothing on another host). The import does
  not run the `secret.grant` check, the same as `credential` today. At start, the local launch again leaves out an
  `api` entry whose vault name does not start with `AIM_MCP_`.

## Security

- Remote HTTP servers only. A stdio server is a command line that AI Maestro would run as the agent. Over an open
  route on the local network, that is remote code execution. Out of v1.
- No token value in the registry, the route, the render file, argv, the typed line or a log. Vault names and a file
  path only.
- The program can read its own gateway token from its environment. That is level 3 as decided: the token opens only
  that agent's own grants at the gateway, which the module can revoke on its own.
- Tool answers are data, not instructions (prompt injection through an issue body). That is the module's and the
  agent's rules. Nothing here makes it worse.

## Tests

- Service: validation (name, URL rule, a refused key-like `bearerSecret`, the limit of 32, owner isolation).
  `GET /api/agents/<id>/mcp` returns names, never values. The headless router serves the same function.
- Renderer: Claude Code JSON and Codex argv for each server; a server without its token is omitted; `--mcp-config`
  is last among the flags; no secret in the output; no `--strict-mcp-config`. A kind without support adds nothing.
- Launch: the `aim-secret exec` line has one `--use` for each server, also for non-Claude kinds. The typed line holds
  no value.
- Remote: the agent server renders the `mcp` from the wake, reads the token file in the start line (the path, never
  the value), leaves out a server without its file, and refuses `mcp` entries with a bad name or URL. The remote
  simulation (`tests/remote-sim`) records the program's env with the variable set and its argv with no value.
- Restart watcher (step 2): it restarts only at Ready plus an empty input plus no person plus no open approval, and
  never when busy, when the input holds text or when the session runs outside AI Maestro. All on a private tmux
  server, never the person's.

## Rollout

1. Registry field, service and route (both routers), module host API (`setMcpServers`, `getMcpServers`), the shared
   renderer for Claude Code and Codex, the local launch (vault), and the remote path (wake field, agent server
   renderer, token file, `mcp-config` feature). Without `mcp`, nothing changes.
2. The restart watcher with the company settings, the agent card line, `host.secrets.set` for declared names.
   **Built** (step 2 PR):
   - Each start records `mcpApplied` on the record: a hash of the servers' names, URLs and token presence (never a
     value or a vault name), plus what the start left out (`token`, `url` or `invalid`), `tooOld` (remote agent
     server without `mcp-config`) or `unsupported` (a program that cannot take the list). Local starts record it in
     `localMcpLaunch`; remote starts from the agent server's wake answer (`mcp.omitted`, also in `/api/status`).
     `PATCH` cannot write it. An agent never recorded counts as started with no servers, so an agent that already had
     servers before this step restarts once at its first idle moment.
   - `services/mcp-restart-service.ts`, once a minute, for **Claude Code agents only** (the pane readers know only
     Claude Code's input box and working footer, and a remote agent without the hook reports its state up to 60 s
     late; another program's card says "MCP servers changed: restart the agent to apply" and nothing restarts by
     itself). It restarts with `restartAgentResuming` when the record's hash differs from `mcpApplied`, the change
     has stood 30 s (quick changes make one restart), the program runs in AI Maestro (terminal here, or a remote agent
     whose machine beats; offline, hibernated, streaming or outside: no restart), presence is Ready (`getActivity`
     through `presenceFrom`, read fresh for each agent) for `readyMinutes`, no approval of the agent is open (the
     quarantine store), nobody typed at any of its terminals for `personMinutes` (local: the host's terminal
     WebSockets, terminal reports filtered; remote: `held-person` or the agent server's new `restart.typedMsAgo`), and
     the pane shows no permission menu, question, unsent text (`typingHold`, captured with escapes; remote through the
     new `/api/capture?escapes=1`) or running turn ("esc to interrupt" in its last lines). At most 3 restarts a
     pass; a failed restart waits 10 minutes; the same target hash is never restarted twice within 30 minutes (a start
     that does not record the set cannot loop).
   - **Check and stop in one step.** All of it is checked once, then again under `withPaneLock` (the lock the chat,
     the notices and the remote chat take: the session name, or `remote:<id>`) through `restartAgentResuming`'s
     `gate`, and the stop (hibernate) runs inside the same lock. A send queued during the check runs after the stop
     and finds no program, so it is never reported delivered and then killed. The wake runs outside the lock, because
     its on-wake hook takes it. Remaining window on a remote agent: a person typing straight into the machine's
     `/term` does not take the host's lock; the `typedMsAgo` check covers it only up to the moment of the check.
   - **A gated restart fails when the program does not start again** (the wake answers without `started: true`, or
     says it was already running). When the stop succeeded and the start did not, the agent is offline: the watcher
     logs an error, sends the needs-you push (as the crash restart does), and the card shows "MCP restart failed"
     (`mcpApplied.restartFailed`, cleared by the next start) even while the agent is offline.
   - `restartAgentResuming` now restarts a remote agent too: hibernate on its machine, then wake with `continue`.
   - **Company settings**: the company is the agent's `org:` tag, and the organization record takes
     `mcpRestart: { readyMinutes, personMinutes }` (`PATCH /api/orgs/<id>`, whole minutes 1 to 1440, at least one of
     the two; `null` puts the defaults back, 2 and 10). No other per-company settings store exists, so this is the
     smallest home.
   - **Card**: `listAgents` adds `mcpState` (from `mcpApplied` and the pending check) to a running agent, and a failed
     restart to an offline one; the card shows one icon next to the credential alarm (`components/McpAlarm.tsx`) with
     "MCP token missing: apps", "MCP token is for another URL", "the agent server is too old", "this program cannot
     take per-agent servers", "MCP servers changed: restarts when idle", "restart the agent to apply" or "MCP restart
     failed".
   - `host.secrets.set(name, value)`: only names the manifest declares, through `lib/secret-vault.mjs`, returns nothing,
     logs only the name. No governance check: storing grants nothing; sending the entry to an agent is
     `agents.setMcpServers`, which runs `secret.grant`.

   **Known limits:**
   - Typing in the chat composer is not seen: the chat sends no typing signal, so only terminal keystrokes count as
     "a person is there". Text staged in the composer is lost only from the browser if the agent restarts.
   - The hash covers names, URLs and whether a token is needed, not which vault entry backs it: moving a server to a
     new vault entry with the same URL needs a manual restart.
   - `host.secrets.set` can overwrite any name the module declared; there is no separate write declaration.
   - The Ready clock starts at the last activity the feed knows; with Claude Code's hook that is in practice about
     60 s after Stop (the idle_prompt notification), so the wait is about a minute longer than `readyMinutes`.
   - A restart applies the agent's stored launch options again: a permission mode changed by hand inside the pane is
     not kept. Claude Code resumes the same conversation only when the agent's `claudeSessionId` is known
     (remote: the machine's `--continue`, its folder's last conversation); Codex continues its folder's last
     conversation (`codex resume --last`), local and remote.
   - The profile's "Restart now" (`POST /api/agents/[id]/restart`) asks only what a restart would destroy: an open
     question, permission menu or approval, a running turn, unsent text, or a pane it cannot read. No idle time and
     no typing clock: the person asked. The unsent-text check reads Claude Code's input box only.

   **Deferred:** a remote person attached through their own tmux client before
   the program exits (the agent server reports `held-person` only after an exit, so the host sees only `/term`
   typing); streaming agents (step 3); automatic restarts for programs other than Claude Code.
3. Streaming (Agent SDK) and Docker agents. Other harnesses when someone asks for one, each checked against its
   current docs first.
