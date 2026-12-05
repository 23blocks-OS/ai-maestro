# OSC 7501, the Program Status Protocol: research (2026-12-05)

Background for [F136](../../backlog/F136-agent-status-from-osc-7501.md). Facts are from the sources at the end, read on 2026-12-05; secondary sources are marked.

## When and who

- Published by Mitchell Hashimoto (creator of Ghostty) on 6 October 2026. Revisions: 0.1 on 2026-09-28 (draft), 0.2 on 2026-10-06, 0.3 on 2026-10-07, 0.4 on 2026-10-10.
- The spec lives in the docs of Rex, the terminal and multiplexer of his company Superlogical. It says it "has no Superlogical-specific functionality".

## Why

From the spec: existing sequences "cover only slices of this"; the progress sequence OSC 9;4 "cannot say that a program is waiting on the user"; notifications are "one-time events". The program "that knows its state reports it, and the terminal keeps a current picture of every program running in it."

## What

- `OSC 7501 ; key=value:... ST` (ST is `ESC \` or BEL). Keys: `state` (required), `id`, `kind` (permission, question, auth; with blocked only), `progress` (0–100), `app`, `title` and `msg` (base64).
- States: idle, working, done, blocked, error; `clear` removes the record. One record per id; `/` in ids makes parent and child.
- Limits: 4096 bytes per sequence, 2048 bytes of decoded msg, at least 64 records per terminal.
- Handshake: the program sends `OSC 7501 ; ? ST` and then `CSI c`. A terminal that supports it answers `OSC 7501 ; ? [: states=...] [: kinds=...] ST` before the `CSI c` answer. No answer means not supported. This is why Claude Code says nothing under tmux 3.8 and older.
- The spec defines a terminal as "one window, tab, split, or pane attached to one pseudo-terminal". It says nothing about multiplexers or forwarding.

## Who adopted it

Senders (agents):

| Program | Since | Source |
| --- | --- | --- |
| Pi | 1.1.0, 7 Oct | Stackness |
| Claude Code | 2.1.295, 8 Oct | Stackness; our test 2026-12-04 (2.1.336–2.1.337) |
| Crush | 0.98.0, 8 Oct | Stackness |
| Codex | merged 9 Oct (#52725, #54114), about 0.163 | Stackness; our test 2026-12-04 (0.174.0) |
| GitHub Copilot CLI | 1.0.106 | tproger (secondary) |
| Grok | 1.0.60 | Orca PR #30261 |
| OpenCode | added 13 Oct, removed 14 Oct | Stackness |
| Gemini CLI, Cursor agent | not yet; requested | Stackness, Cursor forum |

Receivers (terminals, multiplexers, orchestrators):

| Product | How | Source |
| --- | --- | --- |
| Orca | v1.4.230: answers the probe from its own xterm and its hidden-pane emulator, reads reports from the PTY output; "Hooks win; OSC 7501 drives the row when hooks are off, missing, or silent" | Orca #26809, PR #30261 |
| Zellij | 0.46, the attention inbox | AlternativeTo, tproger |
| herdr-core | status comes only from OSC 7501, no screen reading | herdr.dev/core |
| Rex | Superlogical's terminal and multiplexer; reference implementation | spec, Stackness |
| Microsoft Intelligent Terminal | v0.3.33 | WindowsForum |
| tuios 0.9.0, termio 0.56.0, diri 0.9.6, cmux | various | Stackness |
| kitty | on master for 0.50.0 | Stackness |
| Ghostty | in libghostty-vt; the app ignores reports (as of 15 Oct) | Stackness |
| tmux | in October the maintainer called it "premature" (#5713); master added it on 2026-11-12 (a7ae820b, 434ab3a2, 9e5702fb); not in 3.8 | Stackness; tmux repository; our container test 2026-12-04 |

## How others do it without tmux

Each one is the terminal, or owns the pseudo-terminal the agent runs in, so it answers the probe itself:

- Orca answers from its xterm and from an emulator for hidden panes, and parses reports from the PTY output (also over SSH and WSL). Agents inside tmux in an Orca pane "won't report until tmux supports the probe".
- Rex and herdr-core run their own server that keeps each agent's terminal alive (in place of tmux) and answer directly.
- Zellij is a multiplexer like tmux and implemented the protocol in 0.46.

## Rex and remote access

Rex does allow remote access: a Linux server listens on local Unix sockets, and a client reaches it over SSH (`rex -S ssh://user@host ls`, using the system's ssh and keys) or Tailscale. Plain HTTP or another VPN needs `--allow-anonymous`, which gives every connection full access. On Linux, sessions die at logout unless `loginctl enable-linger` is set. The waitlist ended on 2026-12-03. The Linux part is a server only; the app is macOS (a Linux app is in progress, and there is an unofficial Linux client). Not checked: its license and price, and whether its CLI can do what AI Maestro does with tmux (send keys, read the screen, create sessions).

## What it means for AI Maestro

- Claude Code agents: wait for tmux 3.9 and read `#{pane_program_state}`, `#{pane_program_name}` and `#{pane_program_message}`, or subscribe in control mode (`refresh-client -B`, at most one change a second). Upgrading tmux is safe with sessions running; the feature starts with the next new tmux server (container test, 2026-12-04).
- Codex: read today through `pipe-pane` (F136 steps 1–2, v0.107.63).
- Keep Orca's rule: hooks first; OSC 7501 when hooks are off, missing or silent.
- Known mistakes elsewhere: Orca's `worker-start` rejected a live Claude terminal once Orca answered the probe (#32090); Orca read OpenCode's idle as the end of a session, so "agent finished" never fired (#38172); Atomic reported done too early (#3556).

## Sources

- Spec: https://www.superlogical.com/rex/docs/build/program-status
- Rex remote access: https://www.superlogical.com/rex/docs/linux/remote-access ; https://flaviocopes.com/rex/ ; https://news.sulat.com/2026/12/04/rex-open-to-everyone/ ; https://github.com/shuv1337/rex-rune
- Adoption roundup (15 Oct): https://stackness.dev/blog/osc-7501-program-status-terminal-protocol-for-coding-agents
- Orca: https://github.com/stablyai/orca/issues/26809 ; https://github.com/stablyai/orca/pull/30261 ; https://github.com/stablyai/orca/releases/tag/v1.4.232 ; https://github.com/stablyai/orca/issues/32090 ; https://github.com/stablyai/orca/issues/38172
- Zellij 0.46: https://alternativeto.net/news/2026/11/zellij-0-46-brings-built-in-terminal-attention-inbox-for-ai-agents-and-session-previews/ ; https://tproger.ru/news/zellij-0-46-stal-samostoyatelnym-terminalom-i-sobral-uvedomleniya
- herdr-core: https://herdr.dev/core/ ; https://flaviocopes.com/herdr/
- Microsoft Intelligent Terminal: https://windowsforum.com/news/microsoft-intelligent-terminal-adds-osc-7501-agent-status-custom-profiles-and-reliability-fixes.455058/
- Codex: https://codex.danielvaughan.com/2026/10/11/codex-v0163-managed-worktrees-osc-7501-grpc-stdio-agent-ux-maturity/
- Requests: https://forum.cursor.com/t/emit-osc-7501-program-status-in-cursor-agent-idle-working-blocked-done/177003 ; https://github.com/mastra-ai/mastra/issues/26910 ; https://github.com/bakedbean/workspacex/issues/512
