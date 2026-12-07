# B038 — Chat shows nothing while the agent works (web and app)

**Status:** Done (remote part: the fix of spec section 8 is in the code; checked 2026-12-02 on v0.107.30, see below)
**Type:** Bug
**Created:** 2026-11-08

## Description

When an agent is working, the chat shows no sign of it: no dots, no spinner, no "Working" line. The person sends a message and cannot tell whether the agent got it or is working on it. The phone app has the same problem.

- **Expected:** after the person sends, the chat shows the message as received. While the agent works, it shows a working indicator (dots or a spinner, with "Working · Bash · yarn test" when the activity is known), until the reply arrives or the agent needs the person.
- **Actual:** nothing changes until the reply appears.
- **Seen:** reported by Juan on 2026-11-08, on v0.106.111, in the web chat and in the app.
- **To find:** which agents and hosts are affected, and whether the desktop and mobile layouts both fail.

Pointers (read, not yet checked):

- The indicators exist. `components/MobileChatView.tsx` around lines 1069–1079 shows a spinner and "Working · …" when `presenceOf(...) === 'working'`. `components/ChatView.tsx` around lines 986–1006 does the same.
- `MobileChatView.tsx:663` also computes `isWorking` from the view's own message state (`sending`, `pendingMessages`, `isWaiting`, `showPermission`). That is a per-view status heuristic, against the single-source rule in CLAUDE.md, and it can disagree with the server feed.
- `MobileChatView` is also used on desktop through a layout override (see `docs/CHAT-ARCHITECTURE.md`), so one bug can hit both.
- The app is a separate client. Check whether it reads the same status feed.

## Reopened 2026-11-08: remote agents show Working while idle

The first fix shipped in v0.106.112 (PR #841) and was deployed to this Mac, mini-lola and mac-mini. Right after the deploy, Juan opened Dahlia (`operario-dev`, on mac-mini) from this Mac. Her turn had ended long before, but the chat said Working and the dots moved. A moment later it said Ready, then Working again.

- **Expected:** this Mac shows what mac-mini reports: Ready.
- **Actual:** at 02:28:05 UTC, this Mac's `GET /api/sessions/activity` gave `operario-dev: {status: 'active'}` with no hook status. mac-mini's own feed at 02:27:57 gave `status: 'idle', hookStatus: 'waiting_for_input', notificationType: 'idle_prompt'`. Her transcript ends with `stop_hook_summary` at 02:24:26.
- **Cause:** when a remote agent's chat or terminal is open, this Mac proxies its socket to the other host. The proxy (`server.mjs` ~1305, ~1326) calls `sessionActivity.set(sessionName, Date.now())` for every message mac-mini sends: idle screen redraws, chat history replies. This Mac has no hook state for an agent on another host, so `getActivity` falls back to "terminal output in the last 3 s = active". The status flips between Working and Ready with the socket traffic.
- **Why it shows now:** the proxy code is old (the first cross-host version). Before v0.106.112 the dots came from `chat:activity`, which the remote host scraped from its own PTY. Since v0.106.112 the dots follow presence, so the wrong presence now shows as dots. The sidebar and the header were already wrong in this case.
- **Affected:** every agent on another host, while its chat or terminal is open on this host. Agents on this host are not affected (their hook state file decides).
- **Fix:** see section 8 of the spec.

## Checked 2026-12-02 (v0.107.30)

All six steps of spec section 8 are in the code: peer feeds merged with `localOnly`, the proxy tracks activity only for cloud agents (`handleRemoteWorker(..., trackActivity)`), the newest hook report wins in both branches, and the transcript's modified time is no longer used. With 3m-gm's terminal (on mac-mini) open from this Mac for 2 minutes, this Mac's feed said `idle/waiting_for_input` in 24 of 24 samples, and the feeds of the two hosts matched for all 12 mac-mini agents. Not done, kept as ideas: the hook detail from the snapshot (step 2.1) and keeping the detail between tools.

## Why It's Needed

Without feedback, people send the same message again, interrupt agents that are working, or think the agent is down. It breaks trust in the chat, which is the main way people and the app talk to agents.

## Business Case

The chat and the app are the primary interface. A dead-looking chat makes AI Maestro look broken even when it works, and repeated messages waste agent turns.

## Implementation Plan

- Reproduce: send a chat message to a Claude agent on this Mac and to one on another host. Watch the server feed (`getActivity` in `services/sessions-service.ts`) and `useSessionActivity` for the agent's presence during the turn. Find whether the server never reports 'working', the store never updates, or the view doesn't render it.
- Fix at the server or in the store, not in the view (single status source). Remove the local `isWorking` heuristic if it is the cause.
- Show "received" right after the send (the chat's send ack), then "working" from the feed.
- The app: the same check, against the same feed.
- Test across hosts (multi-host rule).
- Effort: S–M, depending on where it breaks.
