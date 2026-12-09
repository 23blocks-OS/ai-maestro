# B047 — The agents CLI is refused on a host that has an access token

**Status:** In progress (step 1 fixed in scripts/shell-helpers/common.sh; steps 2-3 are in the plugin CLI)
**Type:** Bug
**Created:** 2026-12-09

## Description

On a host with the F058 access token set (`~/.aimaestro/access-token`), `aimaestro-agent.sh` fails at once: "AI Maestro is not running at http://<this host's Tailscale address>:23000 (HTTP 401)". The CLI calls its own host by the address in hosts.json, not `localhost`, so the server treats it as a remote caller and asks for the token, which the CLI does not send. `curl localhost:23000/api/sessions` answers 200 on the same host.

Workaround: `AIMAESTRO_API_BASE=http://localhost:23000 aimaestro-agent.sh ...`

Found 2026-12-09 on the MacBook while creating a checker agent for F139.

## Why It's Needed

Every agent that manages other agents (the ai-maestro-agents-management skill) uses this CLI. On a token host it cannot create, wake or list agents, and the error says the server is not running, which is false.

## Implementation Plan

1. The CLI (plugin `src/scripts/agent-helper.sh` / `agent-commands.sh`) calls its own host on `localhost`, and other hosts on their address.
2. When it calls another host that has a token, it sends the token (the deferred "local tools send the token" part of F058), or says clearly that the other host requires one.
3. A 401 says "this host requires the access token", not "not running".
4. Test: a host with a token, the CLI creating and listing an agent.
