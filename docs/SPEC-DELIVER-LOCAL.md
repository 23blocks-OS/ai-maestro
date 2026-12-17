# deliver_local for an assistant that pulls from the relay

Status: approved by the operator on 2026-12-16. Delivery-core change, released on its own.

## Problem

An email gateway (a "front desk") registers on a company's AI Maestro with `POST /api/v1/register` as
`kind: 'assistant'`. It runs on another machine: it has no working folder and no tmux session on this host. It reads
its mail with the AMP API (`GET /api/v1/messages/pending`, then the acknowledgement), which serves only the relay
queue. When a local agent sent it a message, AI Maestro wrote the message to the assistant's file inbox on this host
(and tried its webhook). The gateway never read that file, so it never saw the message.

AMP 05 (Routing) defines `deliver_local` as: WebSocket if the recipient is connected, then its webhook if one is
registered, then the relay queue. The file inbox is an AI Maestro extension for agents whose folder is on this host.

## Rule

One predicate, `deliversBySpec(agent)` in `lib/message-delivery.ts`. It is true only when all of these are true:

1. The agent is an assistant (`kind: 'assistant'`, or the older `metadata.kind`).
2. It was registered through the AMP API (`metadata.amp.registeredVia === 'amp-v1-api'`).
3. It has no working folder on this host (`workingDirectory` is empty).
4. It has no session on this host (its registry record has no `sessions` entry, online or offline).
5. Its registration is not pending.
6. It is not a remote agent (a remote agent already has its own relay path).

When it is true, the message goes through AMP 05 `deliver_local` (`pushBySpec`, then the relay queue):

- WebSocket: if a socket signed in with one of the agent's active API keys is connected, the message is sent there.
  Answer: `delivered`, method `websocket`.
- Webhook: if the registration has `delivery.webhook_url`, one POST. A 2xx answer: `delivered`, method `webhook`.
- Relay queue: otherwise, the message is queued. From the route and federation the entry has the same trust record
  a remote agent's entry gets (verification, operator, the checked key). From the dashboard it has the sender's real
  public key if there is one, and no verification record (as before this change). Answer: `queued`, method `relay`.

What the WebSocket and the webhook receive has content security applied for the message's trust level, as `deliver()`
applies it. A dashboard send or forward from a local agent counts as verified, as it does for `deliver()`.

The webhook POST does not follow redirects (a redirect could lead past the private-address check). A 3xx answer is
a failure, so the message is queued.

An id that this host already pushed or queued for the agent in the last 24 hours (a mesh outbox retry after a lost
answer) is answered `queued` and not pushed or queued again, also after the agent acknowledged it. The record is
`~/.agent-messaging/relay-seen/<agent-id>.json`, written only after a push or a queue write succeeds.

Why rule 1 (assistant), and not only rules 2 to 4: agents that `amp-init` creates are also `amp-v1-api`. Most have a
folder, but one run from `$HOME` or a folder another agent owns has no folder, and it can run outside tmux. Such an
agent reads its file inbox with `amp-inbox.sh`; on the relay queue its mail would expire unread. An assistant never
reads a file inbox: the AMP API has no endpoint for it.

## Where it applies

Every place where a local delivery chooses between the file inbox and the relay queue:

- `services/amp-service.ts` `deliverRouted` (the route, `POST /api/v1/route`, and approved held messages).
- `services/amp-service.ts` `intakeExternalMessage` (federation, `POST /api/v1/federation/deliver`, and the F169 pull).
  The F169 pull treats a `websocket`, `webhook` or `relay` answer as kept (acknowledged upstream, no wake).
- `lib/message-send.ts` `sendFromUI` and `forwardFromUI` (the dashboard), through `pullsFromRelay`. This also fixes
  an older, wider rule there: any `amp-v1-api` agent with no online session (a hibernated local agent made by
  `amp-init`) had its dashboard mail put on the relay queue.

## What does not change

- Every agent the predicate does not pick keeps the file inbox and the wake chain: agents with a folder (hibernated
  or not), agents with a session, `amp-init` agents with no folder, and agents created in the dashboard.
- Remote agents keep their relay path.
- Agents on other hosts: the message is forwarded to their host, which applies this same rule.
- A pending registration receives nothing: the route answers 403, federation 404, the dashboard send fails. The
  approval (`approveRegistration`) only activates the keys and clears the status; it delivers nothing.
- `kind` is set only at registration. An agent's own `PATCH /api/v1/agents/me` can no longer set `metadata.kind`,
  so an agent cannot make itself an assistant.
- No new wire terms or fields. The answers use the AMP route response as it is (`status`, `method`).

## Failure cases

- The gateway is offline and has no webhook: the message waits on the relay queue until the relay TTL
  (`AMP_RELAY_TTL_DAYS`, or the envelope's `expires_at` if sooner). A full queue is refused with 429.
- The webhook fails or times out (10 s): the message is queued. No background retries, so it is never both posted
  and queued.
- The WebSocket send has no acknowledgement at the application level. As in AMP 05, a send to an open socket counts as
  delivered, and the message is not queued. A gateway that keeps a socket open must read its messages from the
  socket. A gateway that only polls `GET /api/v1/messages/pending` opens no socket and gets everything on the queue.
- The webhook attempt waits up to 10 seconds, so the answer to the sender can take that long.
- If `deliver()` throws for any local agent, the route still queues the message on the relay (an older fallback,
  outside this rule and unchanged).
- The assistant later gets a folder or a session on this host: the predicate is false, and it gets the file inbox
  again.
- The operator no longer sees these messages in the assistant's inbox on the dashboard. The sender's sent copy stays.

## Tests

`tests/deliver-local-assistant.test.ts` (real registry, keys, relay and inbox):

- The predicate picks the API-registered assistant and none of the other agents; a folder, a session or a pending
  status turns it off.
- The assistant, with nothing connected: route, federation, dashboard send and forward are all queued, pullable with
  its own key, and no inbox file is written.
- A connected WebSocket takes it (route, dashboard send and forward), nothing queued; the dashboard send is shown
  unwrapped (verified). A webhook that answers 2xx takes it. A webhook that fails: queued, one attempt. A webhook
  that redirects: not followed, queued.
- The same id routed again after the ack: answered `queued`, not pushed or queued again.
- Negative controls, file inbox and no queue on route, federation and dashboard send: an `amp-init` agent with a
  folder and no session (hibernated), an agent with a session, an `amp-init` agent with no folder, and an agent made
  in the dashboard.
- A pending registration: 403, 404, the send fails; nothing queued and no inbox file.

`tests/assistants-contacts.test.ts`: an assistant with a webhook gets its mail through the webhook and no inbox file.
