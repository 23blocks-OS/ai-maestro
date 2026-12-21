# The host pulls external AMP mail for its agents (F169)

**Status:** Proposed (2026-12-13). Nothing here is built. Delivery-core work: the operator reviews this spec, and
the work ships in its own release.
**Related:** F164 (policy on fetched mail, `docs/SPEC-FETCH-POLICY.md`, PR #1191; this spec is its section 11
alternative), F167 (the host checks signatures itself), F027 (inbox sweeper), F073 (wake on message).

Examples use neutral names: the company Acme, its agent `support` with the outside address
`support@acme.provider.example`, and an outside sender `bob@contractor.provider.example`.

## 1. The gap

An agent on a full AI Maestro host can register with an outside AMP provider. The registration is a file,
`~/.agent-messaging/agents/<id>/registrations/<provider>.json`, with `apiUrl`, `apiKey` and `address`. Mail for
that address waits in the provider's relay queue until someone asks for it with `GET /v1/messages/pending`.

On a full host only the agent asks, when it runs `amp-fetch.sh`. Nothing on the host pulls. Mail waits until the
agent happens to fetch; in a real case that was an hour. None of the three notification paths (Stop hook, prompt
injection, pane push) and not the inbox poll can help, because the message is not in the inbox yet.

The VM agent server already solves this for its own agent: `pullMessages` in `agent-container/agent-server.js`
pulls the pending queue, writes each message to the inbox, notifies, and acknowledges only after the write, on
every 60 s heartbeat and right after every wake (`pullAfterWake`). It pulls only from its own host, never from an
outside provider (`ampRegistration` filters those out). The full host needs the same loop for outside providers.

## 2. Goals and non-goals

Goals:

1. Mail from an outside provider reaches the inbox within about a minute, and at once when something says "pull now".
2. A pulled message enters the same intake as a federated message: the same checks, the same stored form, the same
   wake paths. No new notification path.
3. No message is lost and none is announced twice, also when the agent runs `amp-fetch.sh` at the same time.
4. A provider that is down, or a host with 50+ agents, costs little.

Non-goals:

1. Remote agents (an agent in its own machine). Their registrations live on their machine; their agent server
   pulls them itself (decision 6).
2. Isolation between agents. Agents on one host run as one OS user (B021); the server already owns their AMP
   folders. This spec does not move keys anywhere they are not already readable.
3. Changes to the AMP protocol. The pickup and ack calls are used as AMP 05 and 08 define them.

## 3. Where it runs

**One host-wide loop in `server.mjs` startup tasks, not the per-agent subconscious.** CLAUDE.md says the
subconscious runs on the host where the agent lives, and that rule holds: this loop runs on that host and reads the
agent's files directly. But the subconscious object is not a good home. `AgentRegistry` keeps at most 10 agents in
memory (LRU) and starts them on demand, so a host with 20 agents has no subconscious for half of them at any moment.
The inbox sweeper (`lib/inbox-sweeper.ts`, F027) exists for that same reason and is the model here.

New module `lib/external-pull.ts`, started from `server.mjs` next to `startInboxSweeper()`, in full and headless
mode.

- **Which agents:** every registry agent that is local by one shared helper, `isLocalAgent(agent)` (moved out of
  `remoteUrlOf` in `services/agents-wake-service.ts`, so wake and pull never disagree: empty `hostId`, `isSelf(hostId)`
  or `isSelf(hostUrl)`), not deleted, not remote
  (`isRemoteAgent`), not pending approval, with the per-agent switch on (section 9), and with at least one
  external registration (section 5). A live session is not required: mail for a hibernated agent lands in its
  inbox, and F073 starts it when it asked for that.
- **Interval:** each agent is pulled every 60 s, like the agent server.
- **Pull now on wake:** yes. `POST /api/agents/:id/wake` (`wakeAgentRequest`) schedules a pull for the agent 5 s
  after a successful local wake (the agent server's `WAKE_PULL_DELAY_MS`), so the program is up before the wake
  chain types into it. A remote agent's wake is proxied as today; its own agent server pulls after the wake.
- **Pull now on request:** a new route, `POST /api/agents/:id/amp/fetch`, body optional `{ "provider": "<name>" }`.
  The wake route is not enough for a gateway: a wake starts a program, which a gateway that only learned "mail is
  waiting" must not do. The route answers `202 { scheduled: true }` at once and does the pull in the background.
  It is open like the rest of the API (no app-level auth, by design; the F058 token applies on an exposed host). It
  can do nothing but make a pull happen sooner. Calls for one agent join the pull in flight, and a new pull for one
  agent starts at most every 15 s, so a caller looping on the route cannot push a provider into 429 backoff for
  every agent on it. On a host that is not the agent's host it is proxied to that host, as wake is (`remoteUrlOf`). It goes into
  `services/headless-router.ts` too.

A pull in flight for an agent is joined, never doubled (the agent server's `pulling` promise).

## 4. Delivery path

### 4.1 One pull cycle, shared with the agent server

The cycle is the agent server's, moved into a small shared module, `lib/amp-pending-pull.mjs`:

```
for round in 1..ROUNDS:
  GET <base>/messages/pending?limit=LIMIT        (Bearer <apiKey>, 10 s timeout, redirect: error)
  for each message:
    outcome = intake(message)                    written | present | refused | retry
    written, present, refused -> add id to ack list
    retry                     -> leave it at the provider (no ack)
  ack the list
  stop when remaining is 0 or nothing was acked
```

The module knows nothing about inboxes. Each side passes its own `intake` and `ack`:

- The agent server keeps its own intake (`storedMessage`, write, `notifyOrDefer`) and its batch ack
  (`POST /messages/pending/ack`, which AI Maestro's provider serves). Its write changes in one way: `fsync` and
  create-only `link()` instead of a `rename` that overwrites. The container gets a byte-identical copy of
  the module, checked by `tests/agent-container-libs.test.ts`, like `lib/access-token.mjs`.
- The host uses the intake in 4.2 and the AMP 08 ack, `DELETE <base>/messages/pending/<id>`, the call
  `amp-fetch.sh` already makes to every provider. A 404 on ack counts as done (someone else acked it).

So there is one pull loop, not a second invented one.

### 4.2 The host's intake: the federation intake, shared

`deliverFederatedUnrecorded` in `services/amp-service.ts` already takes mail from an outside provider into a local
agent. Everything after its provider authentication moves into one function,
`intakeExternalMessage(input)`, which both paths call. For a pulled message the provider is proven differently:
the host fetched it over the registration's own URL with the agent's key, so there is no provider signature header
to check. Everything else is the same code:

1. **Shape:** `isSafeMessageId(envelope.id)`; `from` and `to` are strings. A bad message is `refused`.
2. **Recipient is the pulling agent.** Never `resolveAgentIdentifier(to)`: a message in this agent's queue goes to
   this agent or nowhere. `to` must equal the `address` of the registration that pulled it, not just any of the
   agent's addresses (`agentHasAddress` accepts every registration's address, so provider A could hand in mail for
   the agent's provider-B address). If not, `refused`.
3. **Idempotence (4.3):** already in the inbox, archive, or the agent's pulled-ids ledger: `present`.
4. **Replay:** `checkReplay` is **not called** on a pull. The timestamp rule does not apply to relay-queue mail
   (AMP 07), and the function always reads and writes the host-wide seen-ids ledger, keyed by id across all agents:
   it would drop the same id fetched for a second agent, and would mark the id seen before the durable write.
   Duplicates are caught per agent in step 3.
5. **Signature (AMP 07):** the sender's key comes from the key the provider vouches for. Pending messages carry no
   sender key (the gap F164 section 9 proposes to close), so the host resolves it as the plugin does since 1.19.66:
   the agent's pin store `<AMP_DIR>/e2e/pins.json` first, else the sender's own provider at first contact
   (`GET /v1/agents/resolve/<address>`, the same resolution F167 brings to the server). It checks the host's
   revocation list (`isRevoked`) and known-keys ledger (`checkKnownKey`), and the agent's pin. A sender is vouched for by
   the provider only when the sender's domain is that registration's own provider (its `apiUrl` origin), as
   `amp-fetch.sh` treats it today; then the host checks nothing itself and pins nothing.
   - verified: `buildVerification({ method: 'federation', ... })` with a new method value `pull`, and a first
     contact is pinned in the agent's pin store (under its lock file `pins.json.lock`) and the host ledger, only
     when the host checked the signature itself against a key it resolved. A vouched-for or unverified sender is
     never pinned.
   - bad signature, revoked key, or a key that differs from a pin or the ledger (KEY CHANGED): `refused`.
   - no key could be found: delivered as `untrusted`, content wrapped. This matches what `amp-fetch.sh` does today;
     federation refuses here, but a pulled message cannot be sent back, and refusing would lose mail the agent
     receives today. (Open question 2.)
6. **The provider's own security block** (`security` or `local.security` on the pending entry) is kept as
   `local.provider_security` with the provider's name, shown only, never taken as this host's check, as
   `amp-fetch.sh` stores it.
7. **Policy:** `policyRefusal(resolveParty(from, provider), agentParty(agent), from)`, the same F042 call as
   federation, with the provider derived as F164 section 4.3 step 3 says. `ask` cannot wait yet, so it refuses
   (`askNotPossible`), as on federation. The quarantine pass rules are the same.
8. **E2E (AMP 14):** `encryptedShapeRefusal` and `recipientE2ERefusal` as on federation.
9. **Write and wake:** `deliver()`, unchanged in what it does: content security, the inbox write, the wake chain
   (stream, channel, pane with `withPaneLock` and `chatPreflight`), `recordWake`, the wake queue on an unconfirmed
   wake, the webhook. The Stop hook and prompt injection find the message in the inbox as they find any other.
   No new notification path.

A refusal on federation goes back to the sender as a 4xx. A pulled message cannot be sent back, so a `refused`
message is **kept, not dropped**: the full message goes to `messages/refused/<sender>/<id>.json` (durable, as in
4.3) before the ack, is never written to the inbox, and is logged with `recordAmpRefusal({ endpoint: 'pull', ... })`
next to `route` and `federation`. This folder is part of F169, shared with F164 when that lands (same folder, same
7-day retention). The refusals view lists it, so an operator can see a refusal after a real key rotation.

The outcome of the intake, explicitly:

| Intake result | Outcome |
|---|---|
| Bad shape, wrong `to`, bad signature, revoked key, KEY CHANGED, policy deny or `ask`, E2E refusal | `refused` |
| The final file already exists (`link()` gives `EEXIST`), or the id is in the archive or ledger | `present` |
| Written and recorded | `written` |
| `deliver()` returns `delivered: false`, any other write error (disk full), a throw, policy file unreadable with fail-closed | `retry` |

`writeToAMPInbox` must report `EEXIST` apart from other failures (today it returns `null` for all of them). A
message that comes back as `retry` 10 times in a row is moved to `refused/` with reason `retry_limit` and acked, with
one log line, so one bad message cannot block the queue.

### 4.3 Idempotence and durable write

- **Ack only after the message is on disk.** `writeToAMPInbox` today writes with a plain `fs.writeFile`. For this
  path the write becomes: write a temp file in the same folder, `fsync` it, then create the final name with
  `link()` (fails if the name exists) and remove the temp file. Only then is the id acked. A crash before the link
  leaves the message at the provider; a crash after the link and before the ack is caught by step 3 on the next pull.
- **Already there:** a message whose id is in the inbox (any sender folder, the `inboxHas` rule), in `archived`,
  or in the agent's pulled-ids ledger is `present`: acked, not written, not announced. The ledger,
  `~/.agent-messaging/agents/<id>/pulled-ids.json` (id to time, kept 7 days), covers a message the agent read and
  deleted while the provider still held it (for example after `amp-fetch.sh --no-mark`). The id goes into the
  ledger after the link, before the ack.
- **Never overwrite, on every server path.** The create-only write becomes the default for every caller of
  `writeToAMPInbox` (route, federation, pull), and `deliver()` skips the wake when the file already existed. So a
  message the provider also pushes by federation after a pull is not written again (read state kept) and not
  announced twice. After the `link()` the folder is `fsync`ed too.
- **The script still overwrites.** `amp-fetch.sh` writes with `echo > file` and checks only the inbox. It can
  replace the host's file (reset read state, drop the verification record), write mail the host refused, or bring
  back an archived message as unread. Fix upstream in the agentmessaging repo (temp file plus `ln`, check the
  archive and `refused/`), merged before the plugin build that ships with F169.
- **Wake once per cycle.** After an outage a queue can hold many messages. Every message of a cycle is written
  through the intake with `deliver(..., { wake: false })`: it writes and fans out to the WebSocket, but runs no wake
  chain, no `wakeIfAsleep` (F073) and no webhook. At the end of the cycle the agent gets **one** wake through the
  normal chain for the newest message, with the count of the others ("and 199 more"), recorded with `recordWake`
  for every id so `handOverDue` (`lib/wake-state.ts`) keeps the poll and the sweeper from announcing them again.
  F073 starts a sleeping agent once, for that wake. The webhook gets one call per cycle with the ids. This does not
  depend on the sweeper, which ignores mail older than 24 h and agents without a live session, so an old backlog
  is still announced.
- **Baseline on first enable.** The first pull of a registration (no ledger yet) writes the queued messages but
  wakes for at most the one summary, never one per message, so turning the feature on across a host does not wake
  every agent once per old message.

## 5. Keys

- The host reads `registrations/*.json` from the agent's own AMP folder,
  `~/.agent-messaging/agents/<agent.id>/registrations/`, keyed by the agent's id, at the start of each cycle (a
  re-registration takes effect on the next cycle). One agent's registration is only ever used to pull for that
  agent, and its messages go only to that agent (4.2 step 2).
- Only external registrations are pulled: a registration whose provider ends in `.aimaestro.local`, or whose
  `apiUrl` origin is this host, is skipped (local mail is already delivered directly).
- The key is sent only to the registration's own `apiUrl` origin. A `fetchUrl` on another origin makes the host
  skip that registration with one log line, so GET and DELETE always go to the same origin. Every request uses
  `redirect: 'error'`, never following a 3xx. `https` is required, except for loopback and private-network hosts.
- The key never appears in a log line, an error message, the status the UI reads, or the decision log. Errors
  carry the provider name and HTTP status only. A test checks that a cycle's log output and status contain no key.

## 6. Coexistence with the agent's own amp-fetch

Both may run. The provider holds a message until someone acks it, so both can see it.

| Case | Result |
|---|---|
| Host writes and acks first | `amp-fetch.sh` never sees it (acked), or sees it, finds the file, skips |
| `amp-fetch.sh` writes and acks first | The host never sees it, or sees it, finds the file: `present`, acks (404 is fine) |
| Both GET the same message at once | If the script lands first, the host's `link()` fails and it does not announce. If the host lands first, today's script overwrites the file (the upstream fix in 4.3) |
| The script found the file and skipped (it does not ack then) | The host acks it on its next cycle |

Who acks: whoever has the file on disk. Acking twice is harmless. No path acks before the file exists, so nothing is
lost. Duplicates: the host announces only a message it wrote itself; a file the script wrote is announced by the
poll and sweeper under `handOverDue`, as today.

Known limit: a message the script writes skips the host's checks (policy, signature) until F164 lands in the
script. With this spec the host usually gets there first, within a minute; F164 still closes the script's path.
Once the host pulls, operators may tell agents that they need not run `amp-fetch.sh` (open question 5).

## 7. Multi-host

- An agent lives on exactly one host, `agent.hostId`. Only the host for which `isSelf(agent.hostId)` is true pulls
  for it. Mesh copies of agents from other hosts are never pulled; and their registration files are not on this
  host anyway.
- **Transfer:** before the export, the transfer service pauses the pull for the agent and waits for a pull in flight to
  end. The pause is written to disk (`~/.aimaestro/external-pull-paused.json`), so a server restart during a
  transfer does not lift it. After a move the source host moves the AMP folder to
  `.transferred/`, and the registry says the agent lives elsewhere, so the source stops for good. The target starts
  on its next cycle once the sealed registrations are in place. A failed or cancelled transfer lifts the pause.
- **Two hosts that both think they own an agent** (a restored backup, a cloned disk) would split the agent's mail
  between them, because each acks what it wrote. The `isSelf` rule prevents the normal case. The Doctor gets a
  check: the same agent id with an external registration on two hosts of the mesh (open question 4).

## 8. Failure and load

- **Cap per pull:** `limit=50`, at most 4 rounds, so at most 200 messages per agent per cycle; the rest wait for
  the next cycle.
- **Stagger:** each agent gets a fixed slot in the minute from a hash of its id, so 50 agents spread over 60 s.
  At most 4 pulls run at once on the host.
- **Backoff per provider origin:** a network error, a timeout or a 5xx puts the provider (the `apiUrl` origin) in
  backoff for all agents: 1 min, doubling to 30 min, reset on the first success. `Retry-After` and 429 are honoured.
  A provider that is down then costs one failed request per backoff step, not one per agent per minute.
- **Backoff per registration:** a 401 or 403 is one agent's problem (an expired key). That registration backs off
  (5 min, doubling to 6 h) and the profile says "re-register with `amp-register --force`".
- **Log once:** one line when a provider or registration enters backoff, one when it recovers; not one per cycle.
- **Timeouts:** 10 s per request; a pending answer over 5 MB is refused.

## 9. Settings

- **Recommendation: on by default.** An agent that registered with a provider asked for that provider's mail; the
  host only delivers it sooner. The poll already announces fetched mail, so wake behaviour does not change in kind.
- **Per agent:** `preferences.externalPull` (on unless `false`, like `messagePollingEnabled`), in the agent
  profile next to "wake on message", with a line per registered provider: address, last pull, last result
  (`ok`, `backing off until …`, `key refused: re-register`). The status comes from a small
  `GET /api/agents/:id/amp/fetch`, never with the key. Text through `t()`, with Spanish in `lib/i18n/es.json`.
- **Per host:** `AIM_EXTERNAL_PULL=on|shadow|off` (default `on`; v0.107.135 shipped `shadow` first, and the operator turned it on the same day), like `AIM_INBOX_SWEEP`. `shadow` makes no
  provider call: it logs which agents and providers it would pull. Recommended rollout: one host in `shadow` for a
  day, then `on`, then the fleet.

## 10. Tests to write

- `tests/amp-pending-pull.test.ts` (the shared cycle): ack only written, present and refused ids; `retry` is not
  acked; rounds stop on `remaining: 0` or an empty ack; a GET or ack error leaves written files unacked; a pull in
  flight is joined.
- `tests/agent-container-libs.test.ts`: the container copy of the module matches.
- `agent-container/agent-server-api.test.js`: the agent server pulls as before on the shared module, and no longer
  overwrites an existing inbox file.
- `tests/external-pull.test.ts` (host loop, stub provider):
  - only `isSelf` agents with external registrations are pulled; remote, deleted, pending, switched-off and
    transferring agents are not; `.aimaestro.local` registrations are skipped;
  - agent A's registration never pulls for agent B; a message whose `to` is not the agent's address is refused;
  - a message already in the inbox, archive or ledger is acked and not announced; the host never overwrites a file
    the script wrote (the `link()` race, both orders);
  - the write is durable before the ack (a fault injected between link and ack: the next pull acks without a second
    announcement);
  - the same id pulled for two agents is delivered to both;
  - bad signature, revoked key, KEY CHANGED: refused, acked, logged with `endpoint: 'pull'`, not in the inbox;
  - no resolvable key: delivered `untrusted` and wrapped; same-provider sender: vouched for;
  - a policy `deny` and an `ask`: refused, same rule id as the federation path for the same message;
  - 200 queued messages: one summary wake, one webhook call, no `wakeIfAsleep` per message, every id recorded so
    the poll and sweeper do not announce them again; a backlog older than 24 h is still announced;
  - first enable: no wake per old message;
  - intake outcome table: `EEXIST` is `present`, disk full is `retry`, 10 retries move the message to `refused/`;
  - refused messages are in `refused/` before the ack;
  - a message pushed by federation after a pull is not rewritten and not re-announced;
  - `to` matching another registration's address is refused; a `fetchUrl` on another origin skips the registration;
  - the pull-now route starts at most one pull per agent per 15 s;
  - a transfer pause survives a restart; `isLocalAgent` agrees with wake for an empty or stale `hostId`;
  - provider down: one request per backoff step for all agents; 401: only that registration backs off;
  - no API key in any log line, error or status answer.
- `tests/route-parity.test.ts`: `POST` and `GET /api/agents/:id/amp/fetch` in headless mode.
- Wake: a local wake schedules one pull after 5 s; a remote wake does not pull on this host.
- Multi-host: an agent whose `hostId` is another host is never pulled here; after a transfer the source stops and
  the target starts.

**Release note** (for the implementing PR, `changes/<branch>.md`):

```markdown
### Added
- **Mail from outside providers arrives on its own** — the host now pulls each agent's external AMP registrations
  (for example a provider.example address) every minute and right after a wake, and delivers the mail through the
  same checks and notifications as any other message. Duplicates and lost messages are guarded against when the
  agent also runs amp-fetch. Per-agent switch in the profile; host switch AIM_EXTERNAL_PULL. (F169)
```

## 11. Relation to a provider notification stream

A provider "tenant notify" WebSocket is being specified in the AMP protocol. When it exists, a gateway holds the
stream and, on a notify event for an address, calls `POST /api/agents/:id/amp/fetch` for the agent. The pull, the
intake and the ack stay exactly as above; the stream only makes the pull happen sooner. The periodic pull stays as
the safety net, because a stream can drop events or be down. Once a stream is healthy for a provider, the interval
for that provider could grow (open question 3). AI Maestro uses the stream's wire format only after it is in the
protocol spec.

## 12. Decisions (approved by the operator, 2026-12-13)

1. **On by default**, after a first run in `shadow` on one host.
2. **Unverifiable senders** are delivered as `untrusted` and wrapped, as `amp-fetch.sh` does today.
3. **Interval:** 60 s always. With a provider notify stream, the stream triggers a pull now and the 60 s pull stays
   as the safety net.
4. **An agent registered on two hosts:** a Doctor warning only.
5. **amp-fetch.sh:** once this ships, the agent-messaging skill says the host fetches for the agent (upstream change
   in the skill's repo).
6. **Remote agents (answered):** the agent server (`agent-container/agent-server.js`) pulls them itself, in the
   same 60 s cycle as its host registration (so also after a wake). Each outside registration (every one that is
   not the host's, with an address) is pulled in its own run, which the host queue never waits for, and stops after
   60 s (the rest waits for the next cycle). It goes to its own apiUrl (`/v1` added when missing, or a routeUrl on
   its origin), with its own key, which goes to no other origin. The rules are this spec's: https except
   loopback and private-network addresses, `redirect: 'error'`, a bounded answer (5 MB), limit 50, 4 rounds, a
   create-only write, then `DELETE <base>/messages/pending/<id>` per id (404 = already acknowledged), provider
   backoff (60 s to 30 min, Retry-After honoured) and registration backoff on 401/403 (5 min to 6 h). A failing
   provider never blocks the host registration or another provider; its state (ok, backoff, key_refused, error,
   skipped) is logged once per change, never with a key. Mail for another address (wrong_recipient), an unsafe id and
   an id already in the inbox from another provider are refused and acknowledged (only `.` and `..` never go in an ack
   URL); when host mail has the id of an outside provider's file, that file moves to `messages/refused/` and the
   host copy is delivered. Every `<` of an untrusted body is escaped inside the wrapper. One notice per provider and cycle: the newest message,
   with the count of the others. **Trust:** the agent server cannot
   run the host's federation intake (signature, pins, policy), so this mail is stored `untrusted`: any
   `verification`, `operator`, `security` or `sender_public_key` the provider sends is ignored, and the notice is
   wrapped as external content. The envelope keeps its signature, `fetched_from` and `delivery_method: 'fetch'`.
7. **F164:** this spec is F164's "host fetches" path; F164's non-goal "no server-side fetch" is dropped when F164
   is next revised.
