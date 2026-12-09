# F142 — An agent map: what an agent is made of, in one view

**Status:** Todo
**Type:** Feature
**Created:** 2026-12-09
**Requested by:** Juan, 2026-12-09, after reading NVIDIA's "Ten lessons from building NeMo Agent Experimenter" (https://nvidia-nemo.github.io/Applied-Research/dev-notes/posts/2026-12-08-ten-lessons-from-building-nemo-agent-experimenter/)

## Description

One view (and one API) that shows what an agent is made of: its program and type, its instructions (CLAUDE.md), skills, hooks, MCP servers and tools, credential, schedules, devices, and which of these are fixed by code and which the model may choose to use.

## Why It's Needed

Today these parts are spread over several settings pages and files. In the NVIDIA post, an optimizer that could not see an agent's workflow only rewrote prompts; once it had a map of the agent, it made real structural changes. The same holds for people and for agents that manage other agents.

## Business Case

People understand and debug their agents faster, and an agent asked to improve another agent can see what to change.

## Implementation Plan

1. A read-only API that collects the parts from the registry, the agent's folder and its program's settings.
2. A view on the agent's profile, as a list or a simple graph.
3. Later: compare two agents, or one agent before and after a change.

Related: F133 (agent definitions), the agent types model.
