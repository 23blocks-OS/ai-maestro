# B007 — Leftovers from the skills and prompts audit

**Status:** Done, except the factory deploy (needs Juan: GitHub billing)
**Type:** Bug
**Created:** 2026-10-01

## Description

Problems the 2026-10-01 skills and prompts audit (v0.47.0) found but did not
fix, because they live upstream or outside its scope:

- ~~**Upstream AMP scripts:** `amp-read.sh` rejected `msg-…` ids;
  `amp-security.sh` wrapped content in an all-caps "data only" marker.~~
  Fixed in v0.47.1 (claude-plugin #34, plugin 1.2.1).
- **Channel MCP server.** Its instructions need a bundle rebuild and a
  manifest version bump (`channels/amp-plugin`) before they change.
- **Voice.** The notification regex still expects the old
  `[MESSAGE] From:` pane format.
- **`scripts/remote-install.sh:1057`** checks for a script that was removed.
- ~~**agent-browser** was behind upstream.~~ Updated to upstream main in
  v0.47.1.
- **Agents CLI.** It cannot hard-delete an agent, although the server
  supports `?hard=true`.
- **lolabot.**
  - `tools/email-send.sh` hardcodes the assistant's address.
  - `tools/heic-convert.sh` hardcodes a transport path.
- **Factory.** lolabot-factory's deploy workflow fails before it starts
  (`startup_failure`), so the refreshed catalog isn't live.

## Why It's Needed

Each one either costs agents a wasted tool call or leaves stale behaviour in
place.

## Business Case

These are small, cheap fixes that keep v0.47.0's claim honest: every prompt
and skill current.

## Implementation Plan

- One small PR per repo. S each.
- Re-run `ai-maestro-plugins/evals/triggers` after any skill change.

## 2026-12-02: where each leftover stands

- Channel MCP server: done. The amp channel plugin 0.1.1 ships the new instructions (they show in sessions today).
- Voice regex for `[MESSAGE] From:`: gone. No voice code parses the pane format any more; only `lib/memory/jev-provider.ts` mentions the old format, and it handles both.
- `remote-install.sh`: fixed in 0.107.38. The check at the update step looked for the removed `check-aimaestro-messages.sh`, so every update skipped the agent tools. It now looks for `aimaestro-agent.sh`. (The other mentions of that name are cleanup lists that remove it, which is right.)
- Agents CLI hard delete: `delete --confirm --hard` (CLI v1.0.10, plugin 1.19.39, ai-maestro-plugins#133). Tested on a live server with a throwaway agent: registry entry and data folder gone, backup present.
- lolabot `tools/email-send.sh`: already fixed (the sender is the first account in `lolabot.yaml` unless `--from`).
- lolabot `tools/heic-convert.sh`: `LOLABOT_TRANSPORT` moves the folder (23blocks-OS/lolabot#13).
- **Factory: still open, and not a workflow problem.** Every run in the private 23blocks/lolabot-factory and 23blocks/lolabots-premium-agents repos ends in `startup_failure` since 2026-08-28, whatever the workflow; Actions is enabled for the org. That is what GitHub does when private-repo Actions cannot be billed (spending limit or payment). Juan: check Settings > Billing for the 23blocks organization. After that, a push to `production` deploys (it is 4 commits behind `main`).
