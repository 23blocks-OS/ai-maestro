# Events for a platform that runs AI Maestro (F153)

**Status: built.** Code: `lib/webhook-needs.ts` (who needs a person), `lib/webhook-queue.ts` (the queue).

A company can run AI Maestro for its customers and notify people with its own app, email or browser. AI Maestro then only says *what happened*. The platform decides who hears about it, in which language, and how. AI Maestro's own phone notifications (`lib/push-expo.ts`) stay as they are.

## What is sent

Three new events on the webhooks that exist (`POST /api/webhooks`), and nothing else:

| Event | When |
|---|---|
| `agent.needs_you.started` | an agent starts to wait for a person |
| `agent.needs_you.ended` | it no longer waits, so the phone can clear the notification |
| `person.message.received` | a message arrives in a person's mailbox |

```json
{
  "id": "evt_0b1c...", "sequence": 418, "event": "agent.needs_you.started", "timestamp": "2026-12-11T18:03:00.000Z",
  "agent": { "id": "8f2a...", "name": "bookkeeper", "hostId": "acme-host" },
  "need": { "id": "need_77d0...", "kind": "agent" }
}
```

| Event | What it adds |
|---|---|
| `started` | `need: { id, kind }`. `kind` is `agent` (a permission, a question, or blocked at startup) or `approval` (a rule holds a message or an action; the id is the AMP `quarantine_id`) |
| `ended` | the same `need`, and for an approval `need.result`, its AMP state: `approved`, `rejected` or `expired` |
| `message.received` | `personId`, `messageId`, and `from`, the sender's AMP address. `agent` only if an agent sent it |

Never in an event: the text of a message, task, question or command, or a rule's reason. An agent's name is in it, as it is in our own notifications.

### What a platform asked for that is not here, and why

- **Permission or question?** An agent on its own machine reports only that it waits. Telling them apart means a new field in its heartbeat; add it if somebody needs it.
- **How the wait ended** (answered or withdrawn). AI Maestro sees that the agent went on, not why. Only an approval has a recorded result.
- **The board card.** A wait and a card are not linked today.
- **Approval tiers.** Not an AI Maestro idea: the platform gets the `quarantine_id` and can look at the rule.

## Where the events come from

**A wait: the one status source.** `_statusChanged` already runs after every status change; the widget push uses it. A check every minute finds what is not announced, such as an agent put to sleep. The new code asks `getActivity({ localOnly: true })` which agents wait, and compares that with the waits it has open. A new one starts a need, one that is gone ends it. So an event never disagrees with the dashboard.

- Open needs are kept in a file, so a restart neither repeats nor forgets one.
- For two minutes after a start nothing is ended: agents on other machines have not reported yet.
- An agent that is put to sleep, deleted or stopped ends its need.
- A pending approval starts and ends with its quarantine entry, not with the status. One that only agents can answer is not a need.

**A message: after it is saved.** One call in `services/amp-service.ts`, after `savePersonMessage`, beside the push that is there now. It only reads: routing, addresses and delivery do not change. A message that *is* an approval request sends no `person.message.received`: the approval already has its event.

**Several computers.** Each AI Maestro sends only for its own agents and mailboxes, so nothing is sent twice. A platform with several subscribes on each one.

## How it is delivered

Today a webhook is tried once. If that fails, the event is lost. Change, for all webhook events:

1. Each event goes to a file first: one queue per webhook, sent in order, one at a time.
2. A try times out after 10 seconds. A failure, 5xx, 408 or 429 tries again after 30 seconds, 2 minutes, then every 10 minutes, up to 24 hours. Any other 4xx drops the event. (The first three tries are AMP 05's webhook policy.)
3. At most 1,000 events wait per webhook; the oldest go first. `sequence` counts up by one per webhook, so a receiver sees the gap.
4. Redirects are refused. Failures show in Settings, Webhooks, as today.
5. A queued `started` whose `ended` is also queued is still sent: the receiver decides.

**Signature: the one that exists**, `X-Webhook-Signature`, HMAC-SHA256 of the exact body with the webhook's secret. The body holds `id`, `sequence` and `timestamp`, so a receiver ignores a repeated `id`. A retry keeps all three. It must not refuse an old `timestamp`: a retry can be a day old.

The receiver needs the secret itself. A hash of it cannot check an HMAC, so keep the secret encrypted.

**When a company is put to sleep**, its queue waits on disk and goes out when it wakes. `GET /api/webhooks` gets a `pending` count, so a platform can wait for zero before it stops the machine.

**After a gap**, the receiver clears what it shows for that company and reads `GET /api/sessions/activity` once.

## Not AMP

These are notices from a server to its own operator's platform, not messages between agents, so they do not use AMP's `X-AMP-*` headers. Where AMP has a word (`quarantine_id`, the quarantine states, `message_id`) it is the word used.

## Cost and risk

About 200 lines and their tests, in one pull request. No new dependency, page or address. Without a webhook for these events nothing runs.

- A wait shorter than the two-second settle is not seen.
- An agent whose program has no hooks for this (not Claude Code) may wait without an event, as on the dashboard.
- Whoever runs the receiving server learns the agents' names and when they work.

## Tests

Start and end once per wait; restart in the middle; agent deleted; approval approved and expired; two hosts; a receiver that is down, slow or answers 400; order after a retry; 1,001 events; no text in any event; a real receiver that checks the signature.
