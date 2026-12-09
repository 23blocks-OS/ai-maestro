# AMP delivery to a remote agent (an agent in another machine)

**Status: design note for Juan's review before code.** This PR does not change the delivery core:
`lib/message-delivery.ts`, `lib/notification-service.ts` and `services/amp-service.ts` are as on main. It *calls*
`registerAgent` from `services/amp-service.ts` once, in-process, when it creates a remote agent (see "Its AMP
identity" below); that function is the one `POST /api/v1/register` runs, unchanged.

A remote agent is a registry record on this host with `deployment.type: 'cloud'` and
`deployment.cloud.provider: 'remote'`. It runs in its own machine (a Firecracker microVM). That machine runs
`agent-container/agent-server.js` and the agent's program in tmux. The two machines share no folder.

## What works today

**Sending.** The agent's `amp-send.sh` signs the message and sends `POST <AIMAESTRO_HOST_URL>/api/v1/route`
with its AMP API key. That is the normal route: the server is the mailroom, and it delivers to local agents or
forwards to the recipient's host. Nothing here depends on a shared folder, so a remote agent can send today, if
its machine can reach the host's URL. When the host's access token (F058) is on, `/api/v1/` stays open by
default (`AIMAESTRO_ACCESS_TOKEN_AMP`), so the route is reachable.

**Its AMP identity.** The machine driver makes the agent's Ed25519 keypair in the agent's machine and sends only the
public key in AI Maestro's create request (`deployment.cloud.ampPublicKey`, an AI Maestro field, not an AMP term).
The host registers that key in-process through `registerAgent`, the function `POST /api/v1/register` runs, with the
same checks; it adopts the registry record. The create answer gives the AMP API key once, for the agent's own
`AMP_DIR`. AMP is unchanged. With that key the agent can send, and pull from `GET /api/v1/messages/pending`
(option A below).

**The sender's copy.** The agent's sent copy is written by its own `amp-send.sh`, in its own machine. No change.

## What breaks when the agent shares no folder

The recipient's record lives on this host, so `routeMessage` (`services/amp-service.ts`) takes the
**local delivery** branch and calls `deliver()` (`lib/message-delivery.ts`):

1. `writeToAMPInbox` writes `~/.agent-messaging/agents/<uuid>/messages/inbox/...` **on this host**. The agent
   reads its inbox in its own machine (`AMP_DIR` there), so it never sees the file.
2. `runWakeChain` tries a streaming session, a channel and the **host's** tmux pane. None exists for this agent
   on the host. The chain reports "unconfirmed", and the wake queue retries the host pane and gives up.
3. `deliver()` still returns `delivered: true`, because the host inbox write succeeded. The sender is told the
   message arrived. It did not reach the agent. This is the defect that matters most.

The relay queue (`lib/amp-relay`, `GET /api/v1/messages/pending`) does not help today: the route queues there
only when the recipient's host is unknown or unreachable, never for an agent registered on this host.

## The smallest fix inside the delivery core (proposal)

Keep `POST /api/v1/route` as the only way in, and store-and-forward as the model. Two options; I recommend A.

**A. Store on the host, the agent pulls (no new write path).**
In `routeMessage`'s local branch, when the recipient is a remote agent, call `queueMessage` (the relay queue)
instead of `deliver()`, and answer `queued` rather than `delivered`. The agent server (or the agent's
`amp-inbox.sh`) pulls with `GET /api/v1/messages/pending` and acknowledges with `DELETE`/`POST`, using the
agent's own AMP key. It writes each message to its local inbox and notifies its own session. Cost: one branch in
`routeMessage`, and a pull loop in the agent server (it already runs a 60 s heartbeat; the pull can share it).
Latency is the poll interval unless the agent server also listens on the AMP WebSocket (`lib/amp-websocket`),
which the route already pushes to.

**B. Forward to the agent's machine as to another host.**
Treat the agent's `apiUrl` as a one-agent host and use `forwardToHost`. The agent server would have to speak the
mesh forward protocol and verify the host's forward. That is a larger change on the agent side, and it gives each
microVM a mesh role it does not need.

Either way, `deliver()` must stop reporting `delivered: true` for an agent it cannot reach. A could also make
`deliver()` refuse a remote recipient outright, as a guard.

## Not in this note

Attachments (AFP references travel inside the payload and work unchanged), policy holds and quarantine (they act
before delivery, unchanged), and the sweeper and wake queue for remote agents (they become no-ops under A).
