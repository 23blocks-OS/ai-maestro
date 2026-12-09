# F139 — agentic-verify: a skill for an independent checker (was: a builder-checker team template)

**Status:** In Progress (skill 0.1.0 written in its own repo, 23blocks-OS/agentic-verify, private until the blog post; trial on real tasks and trigger evals running)
**Type:** Feature
**Created:** 2026-12-09
**Requested by:** Juan, 2026-12-09, after reading NVIDIA's "Ten lessons from building NeMo Agent Experimenter" (https://nvidia-nemo.github.io/Applied-Research/dev-notes/posts/2026-12-08-ten-lessons-from-building-nemo-agent-experimenter/)

## Description

**Decision, Juan 2026-12-09:** this is a practice for some roles in a company, not core AI Maestro. It ships as a skill (`agentic-verify`, like agentic-sql and agentic-support: its own repo, pulled into the plugin), usable without AI Maestro. With AI Maestro the checker can be another agent by AMP and the verdict goes on the task card.

Original idea: 
A team template with two agents: a **builder** that does the work, and a **checker** that verifies it. The checker gets the task and the result (the branch, the files, the running thing), never the builder's own report of success. It inspects the artifacts and runs fresh checks, then answers pass or fail with the evidence. A fail goes back to the builder by AMP; a pass goes to the person who asked.

## Why It's Needed

Agents often say "done" without checking. In the NVIDIA post, stronger instructions and checklists did not fix it; a separate agent that inspects the result and runs its own checks, without seeing the implementer's claims, did. AI Maestro already has the parts: agents, AMP hand-offs, task cards and approval cards.

## Business Case

"Run a company of AI agents and people" needs work people can trust without re-checking it themselves. A builder-checker pair is the simplest team that shows the value of many agents over one.

## Implementation Plan

1. The pattern as a team template: two agent definitions, the checker's instructions (what it receives, what it must run, the pass or fail message with evidence), and the hand-off by AMP.
2. Make sure the checker cannot read the builder's claims: it gets the task card and a reference to the result, not the builder's chat or summary.
3. On the task card: the card shows "checked by <checker>: pass" or the failure, and only a pass moves it to review.
4. Measure on a few real tasks: how often the checker catches a "done" that was not done.

Related: F141 (task stages), F076 (tasks into review).
