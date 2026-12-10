# F138 — Work an agent started in the background counts as Working

**Status:** In progress
**Type:** Feature
**Created:** 2026-12-09
**Requested by:** Juan, 2026-12-09: "sometimes an agent triggers a process or subagent to do something, when that happen that agent is not reported as working but ready and creates the sense than the fleet is actually working less than it really is."

## Description

When an agent starts a subagent or a background process (a background Agent, `run_in_background` Bash, a Monitor, `codex exec`, a build) and its own turn ends, AI Maestro shows it as Ready. The work is still running, so the fleet looks less busy than it is, and the operator may give the agent new work or think it stalled.

Show such an agent as Working, with a short note of what runs ("2 subagents, 1 background command"), until that work ends. A Ready agent with nothing running stays Ready.

## Why It's Needed

Status is how the operator reads the fleet. Today the hook drops subagent events on purpose (`isSubagentEvent` in `scripts/claude-hooks/ai-maestro-hook.cjs`: a subagent's turn ending says nothing about the session), and `Stop` sets the agent idle even when background work continues. Nothing records the work that outlives the turn.

## Business Case

"How much is my company of agents doing right now" is the first question on the dashboard and the phone. Under-reporting background work makes the fleet look idle and invites double assignments.

## Implementation Plan

Status keeps one source (CLAUDE.md, "Agent status has one source"): the new signal goes into `getActivity` / `lib/agent-presence.ts`, never into a view.

1. **Measure first.** On a test agent, start a background subagent, a background Bash and a Monitor, end the turn, and record which signals appear: hook events with `agent_id` after `Stop`, the `SubagentStart` / `SubagentStop` hook events (not installed today: our settings register Notification, PermissionRequest, PostToolBatch, SessionEnd, SessionStart, Stop, StopFailure, UserPromptSubmit), transcript entries, and child processes under the pane.
2. **Claude Code (hooks).** Register `SubagentStart` / `SubagentStop` if they fire for background agents; keep a per-session count of running subagents in the hook state. A subagent event after `Stop` means background work, not a new turn.
3. **Any program (process tree).** For agents in tmux, look for long-lived child processes of the agent program under the pane pid (not the agent itself, not an idle shell). This covers Codex, Grok and plain background commands. Name the process in the note.
4. **Presence.** `getActivity` reports `background: { subagents, processes, since }`. `presenceOf` shows Working with the note; fleet counts count it as working. Needs you still wins over it.
5. **End.** The note clears when the count reaches zero or the processes exit; a missed stop event ages out (for example after 30 minutes with no hook event and no transcript growth), so an agent never stays Working forever.
6. **Tests.** A background subagent keeps Working after `Stop`; Ready after its `SubagentStop`; aging out; a remote-host agent shows the same (multi-host).

Related: F013 (stall alarm: a background job that runs too long), F136 (OSC 7501 status), F070 (push when a long job ends).
