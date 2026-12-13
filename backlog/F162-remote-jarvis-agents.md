# F162 — A Jarvis agent runs in its own machine without a full AI Maestro there

**Status:** In Progress
**Type:** Feature
**Created:** 2026-12-12

## Description

A Jarvis agent is one agent with several parts: the main session, the cerebellum (a fast voice at the agent's
devices and in calls) and its memory. Today all parts expect to run on the AI Maestro host that has the agent's
folder. A remote agent (`deployment.cloud.provider: 'remote'`) runs in its own machine, with only
`agent-container/agent-server.js` beside its program. For a remote Jarvis agent the cerebellum cannot start, the
skills call `localhost:23000` (which is the agent server, not AI Maestro), and its memory is not indexed.

The interim plan runs a full headless AI Maestro in each agent machine. This item makes that unnecessary: the agent
server gets the few things the parts need, and the managing host keeps everything that belongs to a host (devices,
voice, calls, memory database, vault). Spec: [docs/design/remote-jarvis-agents.md](../docs/design/remote-jarvis-agents.md).

## Why It's Needed

- A headless AI Maestro per agent machine is a second server to install, update and watch in every machine, with its
  own registry, mesh role and AMP provider. It costs memory in small machines and it can disagree with the managing
  host about the agent.
- Jarvis agents (Lola, Bruce) move to their own machines. They must keep their voice, their devices, their skills
  and their memory there.

## Business Case

Agents in their own machines are the isolation a platform sells (one agent cannot read another's files). Jarvis is
the agent type with the most parts. If it runs remote with only the agent server, every type does.

## Implementation Plan

1. Skills reach the host: the agent server forwards the agent's own API calls (devices, memory, tasks, board,
   canvas) from its machine to the managing host with the agent's host bearer. The host's access gate accepts that
   bearer only on that agent's own routes.
2. The cerebellum runs in the agent's machine: the agent server loads the Jarvis module through the same
   `createParts(host)` contract, with a host object whose local parts (credential, transcript, sessions, packages)
   are the machine's and whose host parts (say, devices, part status, chat log) call the managing host.
3. Device input and call turns for a remote Jarvis agent go to its agent server; the usual message path stays the
   fallback.
4. Memory: the managing host indexes the remote agent's transcripts through the transcript routes (F160).
5. Vault in the machine: `aim-secret` with the file store; the agent's secret names move once.
6. Docs: what the agent machine image ships. Tests for each step.
