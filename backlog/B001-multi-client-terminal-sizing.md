# B001 — Two browsers on one agent fight over the terminal size

**Status:** Done (0.107.34)
**Type:** Bug
**Created:** 2026-09-19

## Description

Open the same agent in two browsers at different window sizes and the smaller one
renders wrong — the agent's TUI is sized for the larger viewport and gets
truncated or re-wrapped in the smaller.

Reproduced 19 Sep 2026 with two WebSocket clients on one session:

```
both attached            → pane 80x23
A resizes to 80x24       → pane 80x23
B resizes to 200x50      → pane 200x49   ← B wins
A resizes back to 80x24  → pane 200x49   ← A cannot win it back
```

## Root cause — not what it first looked like

The first read was "any client resizes the shared PTY". **That is wrong.**
`tmux list-clients` shows **two attached clients**: each WebSocket spawns its own
PTY running `tmux attach-session`, and **tmux** arbitrates, not our code.

The deciding setting is `window-size latest` (tmux 3.6a default), where "latest"
means most recently **used**, not most recently resized — which is why A could not
reclaim the size without typing.

`server.mjs:2308` does apply any client's resize to its own PTY unconditionally,
but that is one tmux client asking; tmux decides what the window becomes.

## Update 2026-11-02 (0.106.60): the phone no longer attaches in chat mode

The most common case was a phone reading the chat. MobileDashboard kept TerminalView mounted behind
the chat, so the phone stayed an attached tmux client and shrank the window for everyone, and it
ignored `?agent=`/`?tab=` and auto-opened `onlineAgents[0]` (reported by pas-lola and tct-gm).
Now the terminal mounts only in terminal mode, links are honoured, and nothing is auto-selected.
A phone in **terminal** mode still resizes the window: the general fix below is still open.

Checked on 0.106.60 (phone emulation, tmux list-clients): a chat-only phone attaches no client. But
after terminal → chat, the PTY stays attached at phone size for as long as the chat is open, because
a chat client keeps the session alive on purpose (`handleClientDisconnect`, server.mjs ~774: the
hookState and permission watchers live with it). Fix with care: detach the PTY when the last terminal
client leaves, but keep the watchers for the chat.

## Why It's Needed

Two browsers on one agent is ordinary: a desktop and a phone, or a second tab.
Today the second viewer silently gets a broken render and nothing explains why.

## Business Case

Low-frequency, high-confusion. Cheap to fix, and it undermines confidence in the
terminal — which is the feature people trust most.

## Implementation Plan

**Do not copy rDev's `activeWs`.** That is him hand-implementing "last one to type
owns the size" because he has one PTY and no multiplexer. We have tmux, which
already offers better answers:

| option | effect | cost |
|---|---|---|
| `window-size smallest` | every client fits; the big screen letterboxes | one setting |
| `window-size latest` (today) | most recent wins; others truncate | — |
| **tmux session groups** (`new-session -t`) | each viewer gets an independent client and its own size over shared windows | real work, the correct fix |

Session groups are what tmux provides for exactly this. Worth a spike before
picking a setting, because the setting is a trade and the group is a fix.

- Effort: **S** (setting) / **M** (session groups)
- Open question: does a session group break our scrollback capture
  (`capture-pane -S -50000`) or the alternate-screen handling?

## Fixed 2026-12-02 (0.107.34)

A spike on a private tmux server (tmux 3.6a, its own socket) settled it:

- A resize does take the window back, but only when the PTY's size actually changes. In the repro above, A "resized back" to the size its PTY already had, so tmux heard nothing. That was the bug.
- Session groups do not fix it: two grouped sessions over one window both showed 200x49. The size belongs to the window, and groups share windows. Each viewer would also add a tmux session, which AI Maestro would discover as an agent.
- Also: on one host every browser shares one PTY per agent (`terminalSessions`), so it is "last resize wins" there; across hosts each host is its own tmux client.

The fix: a terminal that regains focus (window focus, tab visible) sends its size again, past the "unchanged" filter, unless it is a hidden tab; and the server's resize goes through `claimPtySize` (`lib/pty-size.mjs`), which nudges one row and back when the size is unchanged. Checked on the private server: B took 200x49; A at its unchanged 80x24 stayed 200x49 the old way and got 80x23 with the nudge. Test: `tests/pty-size.test.ts`. Not changed: the phone that stays attached after terminal → chat (above).
