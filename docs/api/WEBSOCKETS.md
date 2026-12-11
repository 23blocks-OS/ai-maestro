# WebSockets

| Path | Public or internal | Purpose |
|---|---|---|
| [`/term`](#term-the-terminal) | **Public** | An agent's terminal: output, keys, size |
| [`/term?chatOnly=1`](#the-chat) | **Public** | An agent's chat, without a terminal. The same chat frames also work on the terminal socket |
| [`/stream-chat`](#stream-chat) | **Public** | Chat with an agent that runs in streaming mode (Agent SDK, no terminal). The phone app uses it |
| [`/status`](#status) | **Public** | What every agent is doing, pushed on each change |
| [`/v1/ws`](#v1ws) | **Public** | An agent receives its AMP messages |
| [`/meeting-chat`](#meeting-chat) | Internal | Meeting timeline. Nothing in AI Maestro sends on it or connects to it today |
| [`/companion-ws`](#companion-ws) | Internal | Only for phone app builds before 1.0.1. New clients use `call:said` on `/term` |
| [`/mesh`](#mesh) | Internal | Data between AI Maestro hosts |

[README.md](README.md) says what public and internal mean. A frame marked *internal* below can change even on a public socket. Ignore frame types and fields you do not know.

## All sockets

The sockets are on the same port as the HTTP API (23000 by default): `ws://host:23000/...`, or `wss://` behind HTTPS. Frames are JSON text with a `type`, except the terminal's own text on `/term`.

**Opening a socket.** Two checks run before the socket opens. A refusal is an HTTP status, not a close code; a browser reports it as close code 1006.

| Check | When | Refusal |
|---|---|---|
| Origin | A browser page that is not an AI Maestro dashboard. A client that sends no `Origin` header passes. One that sends the address it connects to passes | 403 |
| Access token | Only on a host with an access token (off by default). Send `Authorization: Bearer <token>`; a browser sends the cookie `aimaestro_access`. Connections from the same machine pass without it | 401 no token or a wrong one; 403 a token over plain HTTP that is not loopback or Tailscale |
| Path | An unknown path | The connection drops with no answer |

There is no other authentication, except on `/v1/ws` (the agent's AMP key). `/v1/ws` needs the host's access token too: only the HTTP routes under `/api/v1` are open without it.

**A socket that drops stays dropped.** The server never calls back. Every client opens a new one, and gets the state again as described under "On connect".

**You can send as soon as the socket opens.** Frames are kept until the server is ready for them (hosts before this rule lost them on `/term`, `/stream-chat` and `/v1/ws`).

## `/term`: the terminal

`/term?name=<session>[&host=<host id>][&cols=<n>&rows=<n>][&noResize=1]`

| Parameter | Type | Meaning |
|---|---|---|
| `name` | string, required | The agent's session name (its agent name). Letters, digits, `_`, `-`; at most 128 |
| `host` | string | Id of the AI Maestro host where the agent lives, when it is not this one |
| `cols`, `rows` | integers | First terminal size. Default 80 × 24 |
| `chatOnly` | `1` | No terminal: see [The chat](#the-chat) |
| `noResize` | `1` | A terminal that never changes the window's size, for a phone (F156). See below |
| `socket` | string, *internal* | A custom tmux socket path |

**On connect**, in this order:

1. `server-caps`.
2. The scrollback (up to 5,000 lines) as one text frame with colour codes. Nothing if the pane is empty.
3. `history-complete`. Live output starts here.

All open terminals of one agent share one tmux screen: the last `resize` sets the size for all of them. When the last terminal or chat socket of a session closes, the server detaches after 30 seconds; the agent keeps running.

**`noResize=1`** (F156): the socket gets a tmux client of its own, attached with `ignore-size` at the window's size, and never shares the one above. The server sends `fixed-size` before the scrollback. Show the terminal at that size and scroll or zoom on your side. The server drops this socket's `resize` frames, and its chat frames too (use a `chatOnly` socket for the chat). Closing it detaches only its own client. The terminal follows the window: when a desktop resizes the window, the server resizes this client to the new size within about 2 seconds and sends a new `fixed-size` frame, then the redraw at that size. This never changes the window. It works for agents on other hosts and for remote and container agents (the flag is passed on). Needs tmux 3.2 or later.

### Server to client

| Type | Fields | When |
|---|---|---|
| (plain text) | Terminal output, UTF-8 with ANSI codes | All the time |
| `server-caps` | `tmuxScroll`: true | Once, first. Send `tmux-scroll` only after it |
| `history-complete` | none | The scrollback is sent |
| `fixed-size` | `cols`: number, `rows`: number | Only with `noResize=1`: first, the terminal's size, which this socket cannot change; again each time the window's size changes |
| `pong` | none | Answer to `ping` |
| `error` | `message`: string, `details`: string | The session could not be opened; a close follows |
| `status` | `message`: string, `statusType`: `info`, `success`, `warning` or `error` | Only through a proxy: progress of the connection to the other host or machine |
| `connected` | `agentId`: string, `sessionName`: string | Only from a container or remote agent, in place of `server-caps` and `history-complete` |
| `chat:*` | see [The chat](#the-chat) | After `chat:subscribe`, or as a direct answer |

Try to parse each frame as JSON. An object with a string `type` is a frame; anything else is terminal text.

### Client to server

| Type | Fields | Effect |
|---|---|---|
| (plain text) | Keys, as a terminal sends them | Typed into the terminal |
| `resize` | `cols`: number, `rows`: number | Sets the terminal size |
| `tmux-scroll` | `lines`: number, negative is up, at most 100 | Scrolls the tmux history |
| `ping` | none | Answered with `pong` |
| `chat:subscribe` | none | This socket also receives the live chat frames |
| `chat:*`, `call:said` | see [The chat](#the-chat) | |
| `set-logging` | `enabled`: boolean | *Internal.* Turns the server's own session log on or off |

The server never types a JSON object with a string `type` into the terminal. It drops one it does not know.

### Keepalive

| Who | What |
|---|---|
| Client | Send `ping` every 30 seconds. If nothing at all arrives in the next 10 seconds, close and reopen |
| Server | Sends nothing on a plain terminal socket. On a chat socket, and on a terminal socket after `chat:subscribe`, it sends a protocol ping every 30 seconds and cuts a client that misses about two |

### Close codes

| Code | Reason | Open it again? |
|---|---|---|
| 1000 | `Session cleaned up`: the session ended. `Remote worker disconnected`: the other host closed it, for any reason | Yes |
| 1008 | `Session name required`, `Invalid session name`, `Host not found: <id>` | No |
| 1011 | The terminal could not start, or the route to the other machine failed | Yes, with longer waits |
| 4000 | The other machine did not answer after 5 retries | No; let the person try again |
| 4004 | `no_tmux_session`: the agent is not running here | Not in a loop. Wake the agent, then open again |

### Agents elsewhere

| The agent is | What happens |
|---|---|
| On another host (`host=<id>`) | This host connects to that one and passes every frame both ways, after `status` frames. It tries 5 times, then closes with 4000. An agent with no session arrives as 1000, not 4004. When that host asks for an access token, this host sends the one it has for it (Settings → Hosts) |
| On another host, connected directly | Works like a local agent. Leave `host` out |
| In a container, or on a machine of its own (a remote agent) | The host passes the frames to the agent's machine. That side knows only text, `input` (`data`: string, the keys), `resize` and `ping`. It ignores `tmux-scroll`. A chat frame is answered with `chat:error` (and `chat:sendFailed` for a message): use a chat-only socket |

## The chat

`/term?name=<session>&chatOnly=1[&host=<host id>]`

The chat reads the agent's own transcript and types into its terminal. Nothing is sent on connect. **Send `chat:requestHistory` first**: it returns the conversation and starts the live frames. Frames sent before it only get their direct answers.

On a terminal socket the same frames work; send `chat:subscribe` as well to receive the live ones.

### Client to server

| Type | Fields | Effect |
|---|---|---|
| `chat:requestHistory` | `agentId`: string, optional | Answered with `chat:history`. Starts the live frames |
| `chat:requestHistory` (older page) | `agentId`; `before`: integer, the `historyStart` you have; `conversationFile`: string, as received; `through`: integer, optional, a search result's `index` to load down to | Answered with `chat:historyPage` |
| `chat:search` | `agentId`; `query`: string, 2 characters or more | Answered with `chat:searchResults` |
| `chat:send` | `message`: string | Types the message into the agent's terminal and presses Enter. Answered with `chat:sent`, `chat:sendFailed` or `chat:quarantined` |
| `chat:permissionResponse` | `key`: string | Answers an open menu. One letter or digit is pressed as a key; longer text is sent like `chat:send`. Answered with `chat:permissionAnswered` or `chat:error` |
| `chat:cycleMode` | none | Presses Shift+Tab (Claude Code's next permission mode). No answer, except `chat:error` |
| `call:said` | see [Phone calls](#phone-calls) | |
| `ping` | none | Answered with `pong` |

### Server to client: answers

| Type | Fields | When |
|---|---|---|
| `chat:history` | `data`: `messages` (array, the newest 40 or so), `hookState` (object or null), `conversationFile` (string), `lastModified` (ISO time), `historyStart` (integer), `hasMore` (boolean). With no transcript, only `messages: []` and `hookState: null` | After `chat:requestHistory`. Also unasked, when the agent starts a new conversation. It replaces what you have |
| `chat:historyPage` | `data`: `messages`, `start` (integer, the next `before`), `hasMore`, `before`, `conversationFile`; `failed`: true when it could not be read | An older page |
| `chat:searchResults` | `data`: `query`, `total` (integer), `results` (at most 50, newest first: `index`, `uuid`, `timestamp`, `type`, `snippet`); `failed`: true when it could not be read | After `chat:search` |
| `chat:sent` | `message`: string, the text you sent | The server saw it submitted in the terminal |
| `chat:sendFailed` | `message`, `error`: strings | Not delivered: a permission menu is open, only a shell runs, no terminal, or it was never submitted. For `chat:send`, a `chat:error` with the same text follows. |
| `chat:quarantined` | `message`, `reason`: strings; `quarantine`: `id`, `expiresAt`, `held` (true), `reviewers` | The host's rules hold the message until a person approves it |
| `chat:permissionAnswered` | `key`: string | The key was pressed |
| `chat:error` | `error`: string | Any other failure |
| `pong` | none | |

### Server to client: live

| Type | Fields | When |
|---|---|---|
| `chat:messages` | `data`: array of messages, at most 50 | New transcript entries. Drop the ones you have, by `uuid` |
| `chat:hookState` | `data`: object or null | The agent's state or open menu changed (below) |
| `chat:activity` | `data`: `{label, detail?}` (strings) or null | What the agent does right now, for example `Reading`. Only while a terminal of the agent is open; do not depend on it |
| `chat:reaction` | `agentId`, `messageId`: strings; `reactions`: array of `emoji`, `by`, `byKind` (`person`, `agent` or `operator`), `byName?`, `at` | Reactions on a message changed. The list is complete |
| `chat:quarantineOutcome` | `quarantineId`: string; `outcome`: `delivered`, `rejected`, `expired` or `failed`; `text`: string | A held message was decided. It goes to every chat of the host: match it with `quarantine.id` |

### Messages

Entries come from the agent's program. These are the types an app shows; skip the others.

| `type` | Fields |
|---|---|
| `user`, `assistant` | `message.content`: a string or an array of blocks (`{type:"text", text}`, `{type:"tool_use", id, name, input}`...). `queued`: true on a message sent while the agent worked |
| `thinking` | `thinking`: string |
| `tool_result_marker` | `tool_use_id`: that tool call has its result |
| `summary` | `summary`: string, where the conversation was compacted |
| `queue-operation` | `operation`: `enqueue`, `content`: a message that waits its turn |
| `device_message` | `device`, `source`, `text`: something said or typed at one of the agent's devices |
| `speaking_message` | `kind` (`heard`, `said`, `handoff`, `from-main`), `device`, `source` (`said` or `typed`), `text`: the agent's voice part |
| `system_notice` | `kind`, `text`: text from the system, not from a person |

Most have `uuid` and `timestamp` (ISO).

### State and menus

Fields of `hookState` and of `chat:hookState`'s `data` (all optional except `status`):

| Field | Type | Meaning |
|---|---|---|
| `status` | string | `permission_request` (it waits for an answer), `waiting_for_input`, `active` or `working`, `idle`, `ended` |
| `message`, `description` | string or null | The question to show |
| `options` | array of `{key, label, value}` | The menu's choices. Send `key` with `chat:permissionResponse`. `value` is `yes` or `no`. An empty or missing list means the choices are not known: the person answers in the terminal |
| `toolName`, `toolInput` | string, object | What the agent wants to run |
| `notificationType` | string | With `waiting_for_input`: `permission_prompt` or `elicitation_dialog` needs a person; `idle_prompt` does not |
| `source` | string | Where it was read: `pane`, `codex`, `copilot`, `copilot-ask` |

The object can hold other fields; those are *internal*. For Working / Needs you / Ready in a list of agents, use [`/status`](#status), not this.

### Phone calls

A paired phone sends what the person said; the agent's voice answers with audio on the same socket.

| Type | Direction | Fields | When |
|---|---|---|---|
| `call:said` | client | `text`: string, at most 4,000; `deviceId`: string, the paired phone; `agentId`: string; `callId`: string, the call, when there is one | The person said something |
| `call:heard` | server | `via`: `speaking-side` or `pane`; `callId?` | Who took the words. With `pane`, they are typed as in `chat:send` (with its answers) and the reply comes as `chat:messages` |
| `call:text` | server | `replyId`: string; `callId?`; `seq`: integer from 1; `text`: string | A sentence of the reply |
| `call:clip` | server | As `call:text`, plus `part`: integer from 0; `wav`: string, a WAV file in base64 | Its audio. Play in order of `seq`, then `part` |
| `call:done` | server | `replyId`; `callId?` | The reply is complete |
| `call:refused` | server | `callId`, `reason`: strings | The call is not live between this agent and this person. Final |

### Keepalive, closing and errors

| | |
|---|---|
| Client | Send `ping` every 30 seconds and answer protocol pings (libraries and browsers do) |
| Server | A protocol ping every 30 seconds; it drops a client that misses about two in a row (code 1006) |
| Close codes | As on [the terminal](#close-codes): 1000, 1008, 1011, 4000. A chat of an agent with no terminal stays open: history works, `chat:send` fails |
| When the terminal ends | The agent stops or restarts: a chat-only socket stays open and gets the live frames of the agent's next terminal. A terminal socket closes with 1000 |

### Chat with agents elsewhere

| The agent is | What happens |
|---|---|
| On another host | Use `host=<id>`, with the same proxy rules as the terminal, or connect to that host directly |
| A remote agent (its own machine) | `chat:send` works through the agent's machine. `chat:permissionResponse` with one key and `chat:cycleMode` do not |
| In a container | `chat:send`, `chat:permissionResponse` and `chat:cycleMode` fail, and the error says so: the host has no terminal of it. Type on the terminal socket |
| In streaming mode | Use [`/stream-chat`](#stream-chat) |

### Example

```
open    ws://localhost:23000/term?name=backend&chatOnly=1
client  {"type":"chat:requestHistory","agentId":"agent-1"}
server  {"type":"chat:history","data":{"messages":[],"hookState":null,"conversationFile":"/home/acme/x.jsonl","lastModified":"2026-12-10T15:00:00.000Z","historyStart":0,"hasMore":false}}
client  {"type":"chat:send","message":"Run the tests"}
server  {"type":"chat:sent","message":"Run the tests"}
server  {"type":"chat:messages","data":[{"type":"user","uuid":"u1","timestamp":"2026-12-10T15:01:00.000Z","message":{"role":"user","content":"Run the tests"}}]}
server  {"type":"chat:hookState","data":{"status":"permission_request","message":"Do you want to proceed?","description":"Run the tests","toolName":"Bash","toolInput":{"command":"yarn test"},"options":[{"key":"1","label":"Yes","value":"yes"},{"key":"2","label":"No","value":"no"}],"source":"pane"}}
client  {"type":"chat:permissionResponse","key":"1"}
server  {"type":"chat:permissionAnswered","key":"1"}
server  {"type":"chat:messages","data":[{"type":"assistant","uuid":"a1","timestamp":"2026-12-10T15:01:20.000Z","message":{"role":"assistant","content":[{"type":"text","text":"All tests pass."}]}}]}
client  {"type":"ping"}
server  {"type":"pong"}
```

## `/stream-chat`

`/stream-chat?agentId=<agent id>[&name=<agent name>]`

Public, because the phone app uses it. Send `agentId`; `name` alone works for an agent of this host. An agent has one session, however the client names it.

**Opening it has side effects.** It starts the agent when it is not running, and sets the agent's mode to streaming. Open it only for an agent that streams. The agent stops 15 minutes after the last client leaves.

**On connect:** `stream:ready`, then every event of the session so far (at most 5,000), then `stream:replay-done`. Clear your view on `stream:ready` and build it again from the replay.

| Type | Direction | Fields | When |
|---|---|---|---|
| `send` | client | `text`: string | A message to the agent. It comes back as `stream:user`; do not draw it yourself |
| `permissionDecision` | client | `requestId`: string; `decision`: `allow`, `allow-always` (today the same as `allow`) or `deny`; `message?`: string, the reason to deny | Answers `stream:permission` |
| `questionAnswer` | client | `requestId`: string; `answers`: object, question text to the chosen label or own words; `freeform?`: string, a free reply | Answers `stream:question` |
| `ping` / `pong` | client / server | none | |
| `stream:ready` | server | `cwd`: string; `hasToken`: boolean, false when the agent cannot sign in; `resumed`: boolean, events follow | Connected |
| `stream:replay-done` | server | none | The rest is live |
| `stream:user` | server | `text`: string | A message to the agent, from any client or from the system |
| `stream:event` | server | `event`: object, one Claude Agent SDK message (`type`: `system`, `stream_event`, `assistant`, `result`...) | The agent's output |
| `stream:permission` | server | `requestId`, `toolName`: strings; `input`: object; `suggestions`: array or null | The agent asks to use a tool. Denied after 5 minutes |
| `stream:permission-resolved` | server | `requestId`; `decision`: as above, or `timeout` | Answered, by any client |
| `stream:question` | server | `requestId`; `questions`: array, as in the SDK's AskUserQuestion | The agent asks a question. It goes on without an answer after 5 minutes |
| `stream:question-resolved` | server | `requestId`; `decision`: `answered` or `timeout` | |
| `chat:reaction` | server | As in [the chat](#server-to-client-live) | Not part of the replay |
| `stream:error` | server | `error`: string; `code?`: `runtime_conflict` | A failure; a close can follow |
| `stream:exit` | server | none | The session ended. Open a new socket for a new one |
| `stream:restarted` | server | none | The agent was restarted. Open a new socket now |

| | |
|---|---|
| Keepalive | None from the server. Send `ping` |
| Close codes | 1008 `agent runs in the other mode` (also a container or remote agent), `agent is starting`, `no working directory` (also an unknown agent); 1011 `runtime error`. A `stream:error` with the reason comes first |
| Dead socket | The client reopens it. The replay brings everything back |
| Agent on another host | No `host` parameter and no proxy: connect to that host directly |
| Container or remote agent | Refused: `stream:error` (`runtime_conflict`), then 1008 |

## `/status`

`/status`, no parameters. The client sends nothing; the server ignores what it sends.

**On connect:** one `initial_status` with every agent, those of the other hosts included. Then one `status_update` for each change. An update can arrive just before `initial_status`.

| Type | Fields | When |
|---|---|---|
| `initial_status` | `activity`: object, key to entry; `snapshots`: object, agent id and agent name to snapshot (can be missing) | Once |
| `status_update` | `sessionName`: string, the key (`""` when only the agent id is known); `agentId?`: string; `status`: `active`, `waiting` or `idle`; `hookStatus?`, `notificationType?`: strings; `timestamp`: ISO time | Each change. It can repeat the same status |

A client should treat a key it does not have as not known.

**Keys.** A local agent's key is its name. An agent on another host has `name@hostId`, and also its bare name when no local agent has that name. Read `name@hostId` first for an agent of another host.

**An entry of `activity`:**

| Field | Type | Meaning |
|---|---|---|
| `status` | `active`, `waiting`, `idle` | Working, Needs you, Ready. Offline is not here: an agent that does not run has no session in `GET /api/agents`. A stopped agent can still have an entry |
| `lastActivity` | ISO time | |
| `hookStatus`, `notificationType` | string, optional | The agent's own last report. Use `status` |
| `blocked` | string, optional | Why it needs a person when no menu is open, for example a start that failed |
| `hostId` | string, optional | The other host it lives on |

**A snapshot** (for a status bar): `model`, `contextTokens`, `contextWindow`, `contextApprox`, `contextPercent`, `compact` (`none`, `soon`, `now`), `asOf` (ms); optional `modelName`, `mode`, `effort`, `cost` (USD, this session), `cacheExpiresAt` (ms), `cacheWarm`, `lastTurnAt` (ms), `limits` (`fiveHour`, `week`: `percent`, `resetsAt`), `source`. The socket sends them only once; get them again from `GET /api/sessions/activity`, at most every 10 seconds.

| | |
|---|---|
| Keepalive | None, in either direction. There is no `pong`. Ask `GET /api/sessions/activity` every 30 seconds as a safety net |
| Close codes | The server does not close it |
| Dead socket | The client reopens it (the dashboard waits 2 seconds) and gets `initial_status` again |
| Other hosts | One socket to one host shows all connected hosts |
| Container or remote agents | Like any other, from their own reports |

### Example

```
open    ws://localhost:23000/status
server  {"type":"initial_status","activity":{"backend":{"status":"idle","lastActivity":"2026-12-10T15:00:00.000Z","hookStatus":"idle"},"frontend@host-2":{"status":"active","lastActivity":"2026-12-10T14:59:58.000Z","hostId":"host-2"}},"snapshots":{}}
server  {"type":"status_update","sessionName":"backend","agentId":"agent-1","status":"active","hookStatus":"active","timestamp":"2026-12-10T15:01:00.000Z"}
server  {"type":"status_update","sessionName":"backend","agentId":"agent-1","status":"waiting","hookStatus":"permission_request","timestamp":"2026-12-10T15:01:05.000Z"}
```

## `/v1/ws`

An agent receives its messages by the [Agent Messaging Protocol](https://agentmessaging.org). The agent signs in with its AMP key (`amp_live_sk_...`, from `POST /api/v1/register`).

**On connect** nothing is sent. The client sends `auth` within 10 seconds, gets `connected`, then the messages that wait in its relay queue.

| Type | Direction | Fields | When |
|---|---|---|---|
| `auth` | client | `token`: string, the AMP key | First frame |
| `ack` | client | `id`: string, a message id | Removes that message from the queue. Not needed for a message that came on this socket |
| `connected` | server | `address`: string, the agent's AMP address; `pending_count`: integer | The key is good |
| `message` | server | `envelope`: AMP envelope; `payload`: AMP payload; `sender_public_key?`: string; `delivered_at`: ISO time | One message |
| `error` | server | `error`: `invalid_token` | The key is not good; a close follows |

| | |
|---|---|
| Queue | At most 100 waiting messages for each connection; reconnect for more. **A queued message is removed as it is sent**, so save it as soon as it arrives |
| Live messages | Not guaranteed. A message queued while the socket is open comes only on the next connection. Also ask `GET /api/v1/messages/pending` |
| Payload | A live message is the copy with safety marks for an agent; a queued one is as it was signed |
| Keepalive | A protocol ping from the server every 30 seconds. It does not check the answer |
| Close codes | 4001 no `auth` in 10 seconds; 4002 the first frame was not `auth`; 4003 wrong key; 1011 internal error |
| Dead socket | The client reopens it and sends `auth` again |
| Other hosts | No proxy: connect to the host where the agent is registered. This is the socket for a remote or external agent |

## `/meeting-chat`

Internal, because nothing sends on it: the server keeps the subscribers, but no part of AI Maestro calls its broadcast.

| Type | Direction | Fields |
|---|---|---|
| `subscribe` | client | `meetingId`: string. A second one replaces the first |
| `subscribed` | server | `meetingId` |
| `message` | server | `data`: the meeting message |
| `loopGuard` | server | `data`: the loop guard's state |

No message on connect, no keepalive, no close codes, this host only. The client reopens a dead socket and subscribes again. The `meetingId` in the URL is ignored.

## `/companion-ws`

Internal, because only old phone builds (before 1.0.1) use it.

`/companion-ws?agent=<agent id>`

| Type | Direction | Fields | When |
|---|---|---|---|
| `voice:transcript` | client | `text`: string | Typed to the agent as a chat message |

The server sends nothing, also when delivery fails. Close 1008 `agent parameter required`. No keepalive. Agents of this host only; a remote agent works, a container agent does not.

## `/mesh`

Internal. Each host opens one to every other host and gets a copy of that host's own data. See `docs/SPEC-MESH-SYNC.md`.

`/mesh?from=<host id>`, with the other host's access token as a Bearer when it asks for one.

| Type | Direction | Fields | When |
|---|---|---|---|
| `hello` | server | `hostId`, `version`: strings; `protocol`: integer, now 2 | On connect. With another protocol number the client closes and tries again a minute later |
| `full` | server | `feed`: string; `seq`: integer; `items`: object | Each feed on connect and every 5 minutes |
| `change` | server | `feed`, `seq`, `key`: the item; `info`: object, or null when it is gone | An item changed |
| `ping` | server | none | Every 20 seconds |
| `resync` | client | `feed`: string | A `seq` was missed; answered with `full` |

Feeds: `status`, `agents`, `sessions`, `snapshots`, `people`, `worldEvents`, `emails`, `directory`, `projects`, `tasks`, `orgs`, `teams`, `taskSummary`, `capabilities`, `peopleList`, `personDevices`, `boardCards`.

After 45 seconds of silence the client drops the copies and reconnects (2 to 30 seconds). The server sends no close codes.
