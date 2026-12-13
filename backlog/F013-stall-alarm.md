# F013 — Stall alarm: tell a human when an agent is stuck and nothing can confirm it

**Status:** In Progress (a phone push when an agent needs a person, rate-limited per agent, 0.106.17; a blocked startup or crash loop reads as Needs you, 0.106.249; the stall alarms for "needs you for N minutes" and "working with no progress", with the alarm on the card, `lib/stall-alarm.ts`; left: alarms for unconfirmed wakes and wakes that never flush, webhook and AMP channels, Settings → Alerts)
**Type:** Feature
**Created:** 2026-09-25

## Description

When AI Maestro cannot confirm that an agent received a wake or message, or an
agent has been blocked for too long, raise a loud, rate-limited alarm outside
the dashboard, so the stall never stays invisible.

Signals we already compute but only log or return in an API response:
- a wake/notification sent but not confirmed by pane readback;
- `blockedSessions` / pending wakes that never flush;
- an agent in "needs you" (permission / question) for longer than N minutes;
- an agent "working" with no hook event and no transcript growth for N minutes.

Delivery channels (each best-effort with a timeout, so a failing channel never
breaks anything): browser/OS notification, webhook, an AMP message to an
operator agent (e.g. Lola), optionally a phone push. Rate-limited per agent.

## Why It's Needed

We confirm delivery well and escalate to nobody. This week (0.45.x) agents sat
in "needs you" or stuck states that only showed if someone had the dashboard
open. firstmate's `inject_wedge_alarm` (docs/benchmark/firstmate-comparison.md)
is the model: pane-independent alert + durable marker + configurable channels
with `FM_WEDGE_ALARM_TIMEOUT_SECS`.

## Business Case

An autonomous fleet is only as good as its worst silent stall. Alerting turns
"I discovered hours later" into minutes, directly improving the core promise
(agents that keep working) and reducing babysitting.

## Implementation Plan

- `lib/stall-alarm.ts`: pure classifier over the activity feed + delivery
  results (thresholds per condition, env-configurable), rate limiter.
- Hook into the server's existing tick (no new watcher): the status feed and
  wake chain already produce the signals.
- Channels: `notification` (dashboard + OS via the browser), `webhook`, `amp`.
  Settings → Alerts to enable and pick thresholds.
- Effort: M.

## Shipped: the stall alarms (feat/f013-stall-alarms)

`lib/stall-alarm.ts`, on the server's existing minute tick (server.mjs, next to the webhook needs check), no new
watcher and no new status source:

- **needs-you**: `presenceFromActivity` says Needs you (a question, a permission, a blocked startup, a crash loop)
  for `AIM_STALL_NEEDS_YOU_MINUTES` (default 15), counted from the first pass that saw it.
- **working**: the status is Working and the feed's `lastActivity` (the last hook report or terminal output) is
  older than `AIM_STALL_WORKING_MINUTES` (default 10). Claude Code reports each tool batch at least once a minute, so
  this is one tool or model call that did not come back. It must stay under the 15 minute hook TTL, after which the
  feed stops saying Working (the alarm then clears with it).
- Thresholds are host environment variables (the plan's "env-configurable"); 0 turns a kind off. Settings → Alerts
  is still to do.
- One push (`pushStall`, the phone's needs_you channel), again after 1 h and 4 h, then quiet until the agent moves
  on. Any other status, or new activity while working, clears the alarm.
- The alarm rides the feed: getActivity adds `stall: { kind, since }` to the agent's entry, the sidebar card shows
  "Waiting for you for N min" / "No progress for N min", and /mesh carries it to other hosts.
- Multi-host: a host alarms only the agents of its own registry from its local feed (`localOnly`), so one host
  alarms each agent.
- Never acts on the agent.

Not done here (smallest version): unconfirmed wakes and pending wakes that never flush (they are not in the status
feed), a turn that ended on an API error (the hook records `stopFailure`, the feed does not carry it), webhook and
AMP channels, Settings → Alerts, persisting the alarm state across a restart (a restart counts Needs you again from
its first pass).
