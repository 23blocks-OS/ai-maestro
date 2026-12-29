# Which programs an agent may run, and what a signed-in member may do

Status: proposed 2026-12-27. Changes `docs/ACCESS-MODES.md` (mode 3) and `docs/SPEC-MODULES.md` ("The verifier").

## Why

Three rules were too wide.

- `program` took the path of any executable file, so that a sandbox script could start an agent. Any program on the
  computer passed as such a script, a plain shell included.
- A person who signs in through a verifier module could do everything the owner of the computer can. That is right for
  one owner. It is wrong when the module lets in the members of a company or a platform.
- The routes that index documents and code, and the one that reads a conversation, took any path the server can read.

## 1. Programs

1. An agent runs a known program: Claude Code, Codex, Gemini, Grok, Copilot CLI, Pi, OpenCode, OpenClaw, Cursor, Aider.
2. A path is refused. The one exception is a script the owner lists in the server's environment,
   `AIMAESTRO_ALLOWED_PROGRAMS` (absolute paths, separated by `:`, or `;` on Windows). No API can change this list.
3. A new agent has a program: `none` and `terminal` are refused at creation. The owner can still wake an existing agent
   with the terminal only, to sign in or repair it.
4. The rule is checked when an agent is created, when its program is changed, when a wake names another program, and
   again just before launch. So a record that already holds a path does not start either.

## 2. Two kinds of caller

| Caller | How the gate knows | May do |
|---|---|---|
| Owner | the shared token, or a request from the computer itself | everything, as before |
| Member | a credential the verifier module accepted | the list below |

The kind comes from how the request passed the gate, never from a header the client sent. The module's `role` is still
passed on and not used: no role makes a member an owner.

## 3. What a member may do

A **remote agent** is one on its own machine (`deployment.cloud.provider: remote`). Every other agent runs on the
computer itself, in a container or not.

- **Read:** the agents, boards, tasks, projects, teams, meetings, messages, people, devices and schedules. For a remote
  agent also its chat, memory, search, documents and pages. Not pairing, credentials, exports, files, conversation
  files, settings, diagnostics, or anything of another host (`/api/peer/...`).
- **Change:** nothing, except:
  - boards, tasks, comments, projects, team documents, contacts, messages, rejecting a held message, meetings, calls, reactions;
  - for a remote agent only: chat, wake, hibernate, restart, schedules, chat files, canvas answers, card instructions,
    secret requests, devices, speech and metadata.
- **Sockets:** status, meeting chat and AMP. The terminal and companion sockets for a remote agent only; a terminal
  shows, takes chat, and never takes keys.

So a member cannot create an agent, send keys or a raw command to any session, or start anything on the computer.
Reads and changes are both closed unless listed, so a new route is closed to members until it is added (`lib/member-access.mjs`).

**Text to an agent.** An agent acts on what it reads, so a member's text reaches only a remote agent. A message or a
forward to any other agent, or to another host, is refused. A comment on the card of such an agent is kept for people and not
typed into the agent. This is checked where text reaches an agent (`isMemberRequest` in `lib/member-access.mjs`), not per
route. Approving a held message is the owner's. A member's request never counts as one from another host
(`X-Forwarded-From`).

Editing an agent (`PATCH /api/agents/<id>`) stays with the owner, because the record names entries of the computer's vault.

## 4. Files

1. Documents and code are indexed from the agent's own folder. A request may choose a folder inside it, and nothing else:
   the patterns are AI Maestro's own.
2. The real place of each file counts. A link that points out of the folder is left out.
3. A remote agent's files are not on this computer, so nothing is indexed for it here.
4. A conversation is read or imported only from a conversation file (`.jsonl` in a program's projects or sessions folder).

What was indexed before this rule stays in the agent's database until its documents are cleared.

## 5. The access log

`~/.aimaestro/logs/access.jsonl`, mode 0600, one JSON line for each agent creation, session command, file index or import, wake, chat message,
terminal connection, pairing or credential read, and for each refusal of a member. It holds the time, method, path,
answer, how the caller passed, the member's id and role, the address, and what the proxy says the client's address is
(`forwardedFor`: a claim, not a fact). It never holds a body, a query, a token or a cookie. Session commands from the
computer itself go to `access-local.jsonl`, so its own traffic does not push the rest out. Each file keeps 10 MB and one
older file.

## What this does not do

- A member can read cards and messages of every agent, and write cards. An agent that reads its board reads them too.
- A member talks to remote agents, and a remote agent can send messages to the others. It acts as itself, not as the owner.
- It does not separate agents on one computer from each other: they share one user.
- It does not replace the proxy's own rules. A platform should refuse at its proxy too.
- A proxy that sends the shared token for its members makes them owners. It must send each member's own credential.
