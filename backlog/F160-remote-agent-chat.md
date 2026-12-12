# F160 — The chat of a remote agent reads its machine

**Status:** Todo
**Type:** Feature
**Created:** 2026-12-11

## Description

The chat socket (`/term?chatOnly=1`) of a remote agent is handled in `server.mjs` (~2366) as a local stub. The remote-agent simulation (PR #1111, `tests/remote-sim`, scenario s8) showed:

- `chat:send` reaches the agent: `sendChatMessageNow` (~1159) types through `sendRemoteChat` (`lib/remote-agent-chat.ts`) with `chatPreflight` and pane readback. This part works.
- History is empty and `hookState` is `null`: `getChatHistory` (~222) finds the transcript with `resolveJsonlPath` on this host's disk, where a remote agent has none.
- The hookState watcher and the permission poll read this host's files and tmux (`detectPermissionFromPane` ~473), so the chat never shows "working", a question or a permission menu.

## What the chat needs, and where it comes from for a remote agent

| Need | Local source | Remote source |
|------|--------------|---------------|
| History (messages, paging) | `resolveJsonlPath` + `parseJsonlLines` | `client.listTranscripts()` + `client.readTranscript()` (exist), parsed by the same `lib/chat-transcript.mjs` |
| Live updates | `fs.watchFile` on the JSONL | a poll of the transcript size while a chat client is connected |
| Working / idle | hook state file | agent server `statusReport` (F151), already in the heartbeat |
| Permission request with tool details | hook state file | the agent server's newest accepted chat-state file (new route) |
| Question renderers 1 and 2 (`ChatView.tsx`, `MobileChatView.tsx`) | the transcript | the transcript: works once history works |
| Renderer 3 (menu from the pane) | `capturePaneSync` + `parsePermissionMenu` / `parseApprovalForProgram` | `client.capture(200)` + the same parsers |
| Send and answer | `sendChatMessage` | `sendRemoteChat` (done) |

## Decisions

1. **A remote branch in `server.mjs`, not a proxy.** Proxying `chatOnly` to the agent server would need a second implementation of the `chat:*` protocol there, and the chat has paid for duplicates before (`docs/CHAT-ARCHITECTURE.md`, "Known duplication"). Parsing stays in AI Maestro; the agent server serves raw files and pane text.
2. `lib/remote-agent-chat.ts` gets `remoteChatHistory(agent, client)`: the newest transcript under the agent's `cwd` project folder (same naming as `resolveJsonlPathForDir`, `encodeProjectDirName`), parsed with `pageOfMessages`. `getChatHistory` and `getChatHistoryPage` call it for remote agents.
3. One poll per remote agent with chat clients (every 2 s, stopped by `handleClientDisconnect` with the last client): transcript size, status, and the pane capture only when the status is `waiting`. A change broadcasts `chat:history` / `chat:hookState` through the existing functions.
4. `detectPermissionFromPane` gets a text form (`permissionFromPaneText(text, program)`) so local and remote share it. `_lastPermission` stays a cache, never an authority.
5. Status for the page is unchanged: it still comes from the server feed and `presenceOf(agent)`. The chat's `hookState` is the card data, not a second status.

## What the agent server must add

- `GET /api/chat-state`: the state file `readState` already picks (`agent-server.js` ~640), only when its pid is the program in the pane; `{}` otherwise.
- `GET /api/transcripts/file?path=…&from=<byte>`: the tail from a byte offset, so a poll does not read a 50 MB file every 2 s.
- Both listed in `features` on `GET /api/status`. An older agent server without them: full reads (capped) and no permission details; the pane renderer still works.

## Why It's Needed

The chat is the main view for people who are not developers, and the terminal of a remote agent already sends them to it ("Open its chat instead"). Today that chat is empty and never shows a question, so a remote agent that waits for an answer looks idle.

## Business Case

Platforms that run remote agents give their users the chat, not a terminal (F155). Without history and questions the chat is not usable.

## Implementation Plan

1. Agent server: the two routes, the `features` list, unit tests.
2. `lib/remote-agent-client.ts`: `chatState()`, `readTranscript(path, { from })`.
3. `lib/remote-agent-chat.ts`: `remoteChatHistory`, the poll; `server.mjs`: the remote branches in `getChatHistory`, `getChatHistoryPage`, the watcher setup and `detectPermissionFromPane`.
4. Tests: unit tests with a fake client (history from a fixture JSONL, a menu from fixture pane text, the poll stops on the last disconnect); remote-sim s8 checks history is not empty, a fake permission menu reaches the chat as a card, and an answer selects it.

## Risks

- Polling cost across many open chats: one poll per agent, only while a chat is open, with byte offsets.
- Codex, Grok, Copilot and Pi keep transcripts in other folders. Step 1 covers Claude Code; the others need their resolvers to take a file list (open question 2).
- A suspended machine (F158) makes every poll time out: stop polling while the agent is deregistered or offline.

## Open questions for Juan

1. Is 2 s polling acceptable, or should the agent server push changes on its heartbeat or a socket (a later step)?
2. Other programs on remote machines in the first release, or Claude Code only?
3. Should `chat:send` refuse at once while the agent is deregistered (F158), rather than time out?
