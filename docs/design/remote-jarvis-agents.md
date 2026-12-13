# A Jarvis agent in its own machine, without a full AI Maestro there (F162)

**Status: Draft for Juan's review. Phases 1 to 3 are built in this PR (PR #1179); phases 4 and 5 are specified only.**
Backlog: [F162](../../backlog/F162-remote-jarvis-agents.md).

## The question

A Jarvis agent is one agent with several parts (`lib/agent-brain.mjs`): the main session, the cerebellum (a fast
voice at the agent's devices and in calls, from the private Jarvis module) and its memory. A remote agent
(`deployment.cloud.provider: 'remote'`) runs in its own machine. That machine runs the agent's program in tmux and
`agent-container/agent-server.js`. The AI Maestro host that created the agent (the **managing host**) keeps its
registry record, its vault entries, its AMP mailbox and its devices.

Can a remote Jarvis agent keep all of its capabilities with only the agent server in its machine, and no headless
AI Maestro there?

**Answer: yes, for every part.** No part needs a second AI Maestro in the machine. Each part needs either a file of
the machine (then it runs in the machine, beside the agent server) or a service of a host (then the machine calls
the managing host over HTTP, as the agent's own self). The table says which is which. The limits are listed in
"What does not work in this version".

| Part | Needs | Runs in | How |
|---|---|---|---|
| Main session | its folder, its login | machine | unchanged |
| Cerebellum (Agent SDK `query()`) | the main session's live socket (`~/.claude/sessions`), `CLAUDE.md`, the transcript, the model login | machine | the agent server loads the module (phase 2) |
| Cerebellum's voice, devices, calls | the ADP controller key, speech, the phone and meeting sockets | managing host | the module's host calls go to `POST /api/agents/:id/parts` (phase 2) |
| Device input, call turns | the device hub, the call socket | managing host, then machine | the host hands the turn to the agent server (phase 3) |
| Skills (devices, memory, tasks, canvas) | the host API | managing host | the agent server forwards the agent's own calls (phase 1) |
| Memory (index, consolidate, search) | the transcript, the agent database | managing host | the host reads the transcript through the agent server (phase 4) |
| Vault | stored values | machine | `aim-secret` with its file store (phase 5) |
| Status | the one feed | managing host | unchanged: heartbeat report and `partStatus` |

## What the code does today (verified on main, 2026-12-12)

- **Cerebellum.** `server.mjs` (around line 3050) loads modules through `lib/modules.mjs`, builds each module's host
  object with `lib/module-host.mjs`, and keeps the Jarvis parts as `globalThis._speakingSides`. The parts get
  `host.agentParts` (`lib/jarvis-deps.mjs`). The module reads `agent.workingDirectory`, finds the main session in
  `~/.claude/sessions` of the machine it runs on, reads `CLAUDE.md` from the working folder and the transcript from
  `transcriptPath(agent)`, and hands work to the main session with `SendMessage` (a same-machine socket). For a
  remote agent none of that is on the managing host, so `mainSessionName` returns null and the cerebellum never
  starts: device input falls back to the message path, with no error.
- **Skills.** `adp-device.sh`, `aimaestro-task.sh`, `aimaestro-call.sh`, `aimaestro-react.sh` use
  `AIMAESTRO_API` (default `http://localhost:23000`); `memory-search.sh` and the other `common.sh` scripts use
  `AIMAESTRO_API_BASE`. The agent-actions skill's examples name `localhost:23000`. In an agent machine,
  `localhost:23000` is the agent server itself (its default `AGENT_PORT`), which answers 404 to all of them.
- **Device input (G9).** `lib/device-events.ts` gives the words to `_speakingSides.handleReady` when the agent has a
  cerebellum, else sends an AMP message with `sendFromUI`. For a remote agent the message goes to the relay queue
  (`pullsFromRelay`, `queueForRemoteAgent`). The agent server pulls it on its 60 s heartbeat cycle and types the
  notice in its own pane. **It never goes through the agent server's `/api/input` and never through a pane on the
  host.** A person at a device can wait up to a minute for the first answer. With phase 3, a remote Jarvis agent's
  cerebellum answers in seconds; the queue stays the fallback.
- **Create.** `createRemoteAgent` (`services/agents-core-service.ts`) checks `typeProblem`, not
  `containerTypeProblem`, so a remote agent can already be created as type `jarvis` with `brain.cerebellum`. It
  refuses `credential`: that is right, and it stays (see "Credentials"). No change is needed in the create request.
- **Memory (G2).** The subconscious (`lib/agent.ts`, `lib/index-delta.ts`) runs on the managing host for every agent
  that has a database there and reads `.jsonl` files from that host's `~/.claude/projects`. A remote agent's
  transcripts are in its machine, so nothing is indexed.
- **Access gate (F058).** When the host has an access token, an agent's own bearer (`isAgentBearer`, for a remote
  agent the value of its `hostTokenSecret`) opens `POST /api/agents/<its id>/heartbeat` and nothing else.

## Phase 1: the skills reach the managing host (built)

**The agent server forwards the agent's own calls.** A request to the agent server that

- comes from its own machine (loopback, no proxy header),
- is for `/api/agents/<this agent's id>/<area>[/...]` with `<area>` one of `devices`, `memory`, `search`, `tasks`,
  `board`, `canvas`,

is sent on to `AIMAESTRO_HOST_URL` with the same method, path, query, `Content-Type` and body, and
`Authorization: Bearer <AIMAESTRO_HOST_TOKEN>` (a Docker agent: its `AGENT_TOKEN`, as for its heartbeat). The answer
comes back with its status, `Content-Type` and body. Bodies are limited to 8 MB each way. Anything else is not
forwarded (404 as before). The path is matched on its raw form: no `..`, no encoded slash, no second agent id.

So the program in the machine never sees the host bearer (`PANE_SECRET_NAMES` keeps it out of the pane), and the
agent server cannot be used to act as another agent: it forwards only its own agent's paths.

**The scripts find it.** The start line of every wake and restart sets `AIMAESTRO_API` and `AIMAESTRO_API_BASE` to
`http://127.0.0.1:<AGENT_PORT>` when the agent server has a host URL and a bearer. With the default port 23000 the
scripts' own default already pointed there; the variables make it right for any port. No script changes.

**Snapshots.** `adp-device.sh snapshot` prints `value.path` of the answer: a file on the host. For a forwarded
`camera.snapshot` the agent server fetches `GET .../devices/<key>/snapshot` (the newest picture) from the host,
writes it under `~/.aimaestro/device-media/` in the machine (mode 600) and gives that path instead.

**The host accepts the bearer as that agent only.** `lib/access-token.mjs` (and its copy in `agent-container/lib`):
the rule that let an agent's bearer open its own heartbeat now also opens `/api/agents/<id>/<area>[/...]` for the
same `<area>` list, any method, when `checkAgentBearer(<id>, bearer)` is true. A bearer of agent A on agent B's
path is a wrong token (401). With no access token set (the default), nothing changes on the host: the network is the
trust boundary, as before. No new credential and no new wire format: the bearer is the one the agent already sends
with its heartbeat.

**Why not the AMP API key.** The caller resolver (`lib/caller-identity.ts`) already maps an AMP key to its agent,
and that is the right identity for the AMP routes. The skills would then need the key in each script (some come from
the agentmessaging repositories) and the key would be readable by the program. The host bearer stays with the
agent server. If the skills later talk to the host directly, they send the AMP key and the resolver binds them.

## Phase 2: the cerebellum runs in the agent's machine (built, public half)

**The module contract does not change.** The module still exports `createParts(host)` and uses only
`host.agentParts`. The agent server builds a smaller host object with the same shape for the parts it uses
(`lib/jarvis-deps.mjs` keys), in `agent-container/lib/parts-host.mjs`:

| `host.agentParts` key | In the machine |
|---|---|
| `importPackage(name)` | `import(name)` from the agent server's own `node_modules` |
| `agentEnv.ready / prepare / env` | always ready; the env is the agent server's own without its secrets (`PANE_SECRET_NAMES`, `CI`): the program's login in the machine is the cerebellum's login |
| `cerebellumOf`, `relayNote` | the same pure functions |
| `configFor(agent)` | the managing host's answer (`typeConfigFor`), fetched with the agent record |
| `transcriptPath(agent)` | the newest `.jsonl` for the working folder under `~/.claude/projects` of the machine |
| `say`, `prefetch`, `turnDone`, `partStatus`, `log` | `POST /api/agents/<id>/parts` on the managing host |
| `device.look / show / showImage / express / health / listen` | the same route |

`host.apiVersion` is 1, `host.name`, `host.log` and `host.dataDir()` are there too. The agent record the module
sees is the managing host's record with `workingDirectory` set to the folder the program runs in (the wake's `cwd`,
else `WORKSPACE`), because the module looks for the main session by that folder.

**Which module.** The agent server looks in `AIMAESTRO_MODULES_DIR` (default `~/.aimaestro/modules`) for a folder
whose `aimaestro-module.json` has `module: 1`, `requires.hostApi: 1` and `provides.agentTypeParts` with `jarvis`, and
imports its `entry` (a relative path inside the folder). It loads the module only when the managing host says the
agent is a Jarvis agent with a cerebellum. Without a module, or when it fails, the agent server works as before and
says why once in its log. `/api/status` lists `parts` in `features` when the parts are loaded.

**The managing host's route.** `POST /api/agents/<id>/parts` with `{ "op": "<name>", "args": [...] }`, for a
remote agent only, with the agent's host bearer (`checkRemoteAgentBearer`, the heartbeat's check): the bearer is
that agent's, so every call acts as that agent. `services/remote-parts-service.ts` runs the host's own
`buildJarvisDeps` function for the op, with the agent id from the path, never from the body. Ops: `agent` (the
record and `configFor`), `say`, `prefetch`, `turnDone`, `partStatus`, `log`, `look`, `show`, `showImage`, `express`,
`health`, `listen`, `fallback`. Any other op is 400. The headless router serves it too.

**The module's side (private repository, a contract only).** Nothing has to change in the module for the contract
above. Two things it must keep true, and one it should do:

1. Use only `host.agentParts` (it does), and treat a rejected promise from `say` or a device call as "not played"
   (the host may be unreachable).
2. Read the working folder only from `agent.workingDirectory` (it does).
3. Should: install as a module folder in the machine image with `aimaestro-module.json`, without its tests and
   testbed (the existing `module-package.json` already lists that).

## Phase 3: device input and calls reach the cerebellum in the machine (built)

On the managing host, `globalThis._speakingSides` becomes a small router (`lib/remote-parts.mjs`) in front of the
module's parts (or in front of nothing, when the host has no Jarvis module):

- a local agent: the module's parts, as before;
- a remote agent with a cerebellum: `POST /api/parts/turn` on its agent server (with `AGENT_TOKEN`, as every host
  call to it). The body is the turn without the `fallback` function: `deviceKey`, `deviceName`, `text`, `source`,
  `via`, `person`, `note`, and `fallbackId`. The answer `{ "taken": true|false }` is the answer of `handleReady`.
  When the machine cannot be reached or says false, the host's own fallback runs at once (the message path).
  When the cerebellum takes the turn and fails later, it calls the host's `fallback` op with the `fallbackId`; the
  host runs the fallback it kept for that id (for 10 minutes, for that agent only).
- `ensure` (a tap on the device's microphone) and `prepare` go to `POST /api/parts/ensure`. `keepWarm` on the host
  skips remote agents; the agent server keeps an `always` cerebellum warm itself, on its heartbeat.

Calls: the phone's `call:said` already goes through `_speakingSides.handleReady`. The cerebellum's `say` with a
`call:` key comes back through the parts route and plays on the call socket on the managing host.

## Phase 4: memory (specified)

The subconscious stays on the managing host (the agent database lives there, `memory-search.sh` asks there).
For a remote agent, the index step reads the transcripts through the agent server:

1. `GET /api/transcripts` lists the machine's transcripts; keep those of the agent's working folder (the same rule
   as `newestTranscript` in `lib/remote-agent-chat.ts`).
2. For each, `GET /api/transcripts/file?path=…&from=<bytes already indexed>` (F160) appends the new bytes to a mirror
   file under `~/.aimaestro/agents/<id>/remote-transcripts/<project dir>/<file>.jsonl` on the host.
3. `runIndexDelta` treats the mirror folder as the agent's project folder, so the existing ingest, the hourly index
   and the nightly consolidation work unchanged.

A machine that is stopped (F158 `stopped`) is skipped; its next run catches up from the stored offset. Memory
search for a remote agent already goes to the managing host through phase 1.

## Phase 5: the vault in the machine (specified)

- The image installs `aim-secret` (`scripts/install-aim-secret.sh`) and sets `AIM_VAULT_BACKEND=file`: a VM has no
  keychain. The file store keeps its key next to the data; the VM is the agent's alone, so that is the same trust.
- `aim-secret request` asks the person through the AI Maestro chat: it calls the host API, so it goes through the
  phase 1 forward (`AIMAESTRO_API`). To add: `secret-request` to the forwarded areas, after checking its route shape.
- Moving a local agent: the operator lists the secret names the agent uses (`aim-secret list` on the old host, the
  agent's MCP `bearerSecret` names) and stores each in the machine with `aim-secret set NAME`. Values never travel
  through AI Maestro. The agent's own `credential` (its Claude login) is not moved: the machine signs in itself.

## Credentials

`createRemoteAgent` refuses `credential`, and stays so. The cerebellum in the machine runs on the machine's login
(the same as the main session's). A Jarvis agent that had its own account on its old host signs in again in its
machine (subscription login or an API key in the machine's environment, which the image builder places).

## Moving an existing local Jarvis agent to its own machine

1. The machine driver makes the machine and keeps the agent's AMP key pair (from the export).
2. `POST /api/agents` with provider `remote`, the agent's old `id` (F161), `type: 'jarvis'` and its `brain`. The
   old local record must be gone first (F161 refuses a live id): export, delete the local agent, create remote.
3. The working folder and `~/.claude` (transcripts, the session history) are copied into the machine. The memory
   database stays on the managing host under the same id.
4. Secrets as in phase 5. Devices stay owned by the managing host (same id): nothing to pair again.
5. Juan's order (2026-12-12): Lola first; the old agent stays hibernated until the new one is checked.

## What the agent machine image must ship

Built by the VM image builder (not this repository); listed here and in `agent-container/README.md`:

- Node 22 or newer, tmux, the agent's program (`claude`), `jq`, `curl`.
- The agent server folder (`agent-server.js`, `lib/`) with `npm install`, plus `@anthropic-ai/claude-agent-sdk` and
  `zod` at the versions AI Maestro's `package.json` pins (the cerebellum imports them).
- The Jarvis module folder under `~/.aimaestro/modules/jarvisbot` (private, installed separately).
- The AI Maestro plugin (skills and scripts), as for any agent.
- `aim-secret` with `AIM_VAULT_BACKEND=file` (phase 5).
- The packages the agent's own skills need (for example Xvfb, cron, uv): the image builder's choice per agent.
- Environment: `AGENT_ID`, `AIMAESTRO_HOST_URL`, `AIMAESTRO_HOST_TOKEN`, `AGENT_TOKEN`, the AMP identity variables,
  `WORKSPACE`; optional `AIMAESTRO_MODULES_DIR`.

## What does not work in this version

- **Meeting board operations** (`deviceOps` of the meetings module: board, draw, present...) are host functions
  that are not forwarded. A remote cerebellum has the device tools (look, show, express, health, listen) but not the
  board tools. To add when a remote Jarvis agent joins meetings: one more op per board function.
- **Microphone recordings from `adp-device.sh listen` and `watch` frames** are host paths; only snapshots are fetched
  into the machine. A host route that returns a recording's bytes is needed (a small addition to the devices API).
- **Memory indexing** (phase 4) and the **vault move** (phase 5) are specified, not built.
- `/api/calls` (call a person) and the team task routes are not agent-scoped paths, so they are not forwarded. They
  work when the host has no access token (anonymous, as today).

## Risks

- **A bearer that acts.** The host bearer now opens more than the heartbeat when the access gate is on. It opens only
  its own agent's areas, it is 32 random bytes, it never reaches the pane, and a rotation (F154) replaces it. A leak
  lets someone act as that agent on those areas, which is what the agent itself can do.
- **Vault reads.** The bearer check reads the vault on each call (`checkRemoteAgentBearer`). A cerebellum turn makes a
  few `say` calls; that is a few vault reads per turn. If it shows in latency, cache the expected value for a minute.
- **Two cerebellums.** The router never runs a remote agent's turn on the host, and the agent server runs only its
  own agent, so one agent has one cerebellum.
- **Module drift.** The agent server's host object is a second implementation of the `agentParts` keys. A test holds
  its keys equal to `lib/jarvis-deps.mjs`'s, as `tests/jarvis-deps.test.ts` holds those.

## Test plan

- `agent-container/agent-server-api.test.js`: the forward (own id passes with the host bearer, another id and
  non-loopback do not, the body and status come back, the snapshot path is rewritten); the start line carries
  `AIMAESTRO_API` and `AIMAESTRO_API_BASE`.
- `agent-container/parts-host.test.js`: the module is found by its manifest; a module with a wrong manifest is
  refused; `createParts` gets `agentParts` with the same keys as `lib/jarvis-deps.mjs`; host ops go to the parts
  route with the bearer; `/api/parts/turn` hands the turn to the parts and returns `taken`; the fallback calls back.
- `tests/access-token*.test.ts`: the agent bearer opens its own areas, not another agent's, not other paths.
- `tests/remote-parts.test.ts`: the router sends a remote agent's turn to the agent server and falls back when it is
  unreachable or declines; local agents go to the module; the parts service refuses a wrong bearer, a non-remote
  agent and an unknown op, and runs the fallback only for its own agent.
- `tests/remote-agent-create.test.ts`: a remote agent of type `jarvis` with `brain` is created; `credential` is
  still refused.
- By hand, on a test machine: a Jarvis agent with the module in its machine answers at a device in seconds and its
  status shows the cerebellum's part.
