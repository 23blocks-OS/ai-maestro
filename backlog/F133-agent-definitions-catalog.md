# F133 — Agent definitions: list them, add one from a repo URL

**Status:** Done (0.107.0-0.107.3: types from a manifest, add from a repo URL, update and remove, skills)
**Type:** Feature
**Created:** 2026-11-24

## Description

People can make their own agent definitions and use them in AI Maestro. An agent definition is a repo (a framework such as lolabot or jarvisbot) that sets up a new agent: its card, skills, tools and its type (Lola or Jarvis, since 0.106.290).

- Settings gets a list of agent definitions: name, repo URL, the type it makes, version, and where it came from (built in or added).
- "Add from repo URL" reads a small manifest at the repo root and adds the definition to the list. A private repo works when the host's git can read it.
- The New agent form offers the definitions after Type: pick one, and the new agent's folder is set up from it.

## Why It's Needed

Juan, 2026-11-24: "we should add some feature to AI Maestro to list and add (repo url) supported agents, that way people can create their own agent definitions". Today an agent made from lolabot is set up by hand (`setup.sh` in a checkout), and AI Maestro does not know which framework an agent came from. It also makes the split clear: AI Maestro is the container and orchestrator, and a definition says what an agent is made of.

## Business Case

- Activation: a new user picks "assistant" or "coding agent" in the New agent form instead of following a setup guide.
- Positioning: other teams (for example a partner building on jarvisbot) ship their own agent definitions without changing AI Maestro.
- Private definitions (jarvisbot, the Jarvis type and its cerebellum) stay private: they are added by URL on the hosts that can read them, and are never in the public repo.

## Implementation Plan

- Manifest in the definition repo (name, description, type `lola` or `jarvis`, brain parts to turn on, the setup command, the skills or plugins it needs, minimum AI Maestro version). Check first whether AMP/ADP or the Claude Code plugin manifest already has a shape to reuse (protocol first); otherwise keep it AI Maestro's own file.
- `~/.aimaestro/agent-definitions.json` lists them; a service plus `GET/POST/DELETE /api/agent-definitions` (and the headless router).
- Creating from a definition: clone at a pinned commit into the agent's folder, show the setup command, run it only after the person confirms (it is code from that repo), set `type` and `brain` from the manifest.
- Updating: show when the repo has a newer version; never overwrite the agent's own files (lolabot's `cp -n` rule).
- Multi-host: the definition list is per host; the form uses the list of the host the agent is created on.
- Effort: L. Open questions: one manifest file name, and whether a definition can also change an existing agent.
