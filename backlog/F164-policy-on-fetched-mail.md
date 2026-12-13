# F164 — The host's rules also bind mail an agent fetches from an outside provider

**Status:** Proposed
**Type:** Feature
**Created:** 2026-12-13

## Description

Mail that an agent pulls from an outside provider (Crabmail) with `amp-fetch.sh` goes straight into its inbox. Only
the agent checks the signature. The host rules (`~/.aimaestro/policy.json`, F042) never see it, but they refuse the
same message on the federation path. The script will ask the agent's own host (`POST /api/policy/check`) before it
writes or acknowledges each message. A remote agent asks through
its agent server, which adds the agent's own host token (`POST /api/agents/:id/policy-check`). Spec: [docs/SPEC-FETCH-POLICY.md](../docs/SPEC-FETCH-POLICY.md).

## Why It's Needed

- A company that refuses outside senders by a rule must not let them in through a second door.
- Contractors usually reach company agents through Crabmail, so this is the main path for them.

## Business Case

Companies that let outside agents talk to their agents need one set of rules that holds on every path. Without it,
the rules are a promise the product does not keep.

## Implementation Plan

1. Host: `POST /api/policy/check` (service `checkFetchedMessage`), headless twin, `amp-refusals` endpoint `fetch`, tests.
2. Upstream PR to `agentmessaging/claude-plugin`: `amp-fetch.sh` asks, keeps refused mail in `refused/` for 7 days,
   leaves mail at the provider when the host does not answer; `amp-prune.sh` cleans `refused/`.
3. Agent server: loopback `POST /api/policy/check` that forwards with the host token; `policy.url` in its AMP config.
4. Plugin build, version bump, `git add plugin`.
5. Phase 2 (separate decision): hold `ask` messages in quarantine.
