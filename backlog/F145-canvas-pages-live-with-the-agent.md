# F145 — Where canvas pages live: in the agent's data, optionally published to its repository

**Status:** Done (v0.107.87)
**Type:** Feature
**Created:** 2026-12-09
**Requested by:** Juan, 2026-12-09: "canvas document goes to the agent repo, right? right?"

## Description

**Today they do not.** Canvas pages are written to `~/.aimaestro/agents/<agent-id>/canvas/` (the agent-actions skill and `app/api/agents/[id]/canvas`), which is AI Maestro's own data folder for the agent, not the agent's working directory or git repository. So:

- they are not in git: no history, no review, no backup through the repository;
- they are not with the project the page is about;
- whether they travel with the agent is not clear: the export zip (`services/agents-transfer-service.ts`) lists database, avatar, messages, skills, hooks, keys and registrations, and a search for "canvas" there finds nothing. **To check first:** does export/import or a move to another host carry the canvas folder? If not, that is a bug (pages lost on a move), filed separately.

Proposed model: the canvas folder stays the agent's own (pages belong to the agent, not to one project: an agent can work in several folders, and some pages are personal or sensitive), and a page can be **published** into the agent's repository when it is worth keeping with the code.

1. **The canvas travels with the agent.** Export, import and moves carry `canvas/` (with its interactions folder left out or capped). Test on a move between hosts.
2. **History in place.** The canvas folder is a git repository of its own (F090), so every write by the agent or a person is a commit: history and undo without touching the project repo.
3. **Publish to the repository.** A "Save to project" action (and an agent command) copies a page into the agent's working directory at a configured path (default `docs/canvas/<name>.html`), as a normal file the agent or person then commits like any other change. It is a copy with a link back, not a live mirror: two-way sync between two git histories is a source of conflicts for little gain.
4. **Optional per agent:** "canvas lives in the repository" for agents whose repository is the right home (a docs or website agent): the canvas path points at a folder inside the working directory. Off by default; secrets and personal pages make it unsafe as a default.

## Why It's Needed

Juan expected pages to be in the agent's repository. They are not, and they may not survive a move. Pages that matter (a design, a report a client saw) should have history and a home next to the work.

## Business Case

Agents are the core entity and move between hosts; their output must move with them. Pages kept with the project are reviewable and backed up like the rest of the work.

## Implementation Plan

1. Check export/import/move for `canvas/`; file a bug and fix if it is missing (test across two hosts).
2. Canvas folder as its own git repository, committed on every write (with F090 and F144's history).
3. "Save to project" (UI button, `POST /api/agents/:id/canvas/publish`, headless router, CLI or skill command): copy into the working directory, report the path; never commit for the person.
4. Per-agent setting "canvas folder inside the working directory", off by default, with a warning about secrets.
5. Docs: the agent-actions skill says where pages live and how to publish one.

Related: F144, F146, F090, F081 (devices follow the agent: the same rule for all agent data).
