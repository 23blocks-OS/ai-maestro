# F150 — A whole team from one repository

**Status:** Todo
**Type:** Feature
**Created:** 2026-12-10
**Requested by:** Juan, 2026-12-10, after reading the Open Factory Spec (https://github.com/warpdotdev/open-factory-spec, v0.1, MIT)

## Description

One repository describes a team: its agents, the type of each, its instructions and skills, its schedules and its task templates (F148). "Add a team from a repo URL" makes them all. F133 does this for one agent type.

## Why It's Needed

A team that works well cannot be copied. The person makes each agent by hand, and nothing records what changed in the team and when.

## Business Case

A new user gets a working team in one step. A partner can ship a team, as they can ship an agent type today. The team is in version control.

## Implementation Plan

1. Extend the F133 manifest with a list of agents; check the Open Factory Spec and the Claude Code plugin manifest for a shape to reuse first.
2. Show what will be made, and run setup code only after the person confirms (the F133 rule).
3. Names that exist already: ask; never overwrite an agent.
4. Secrets by name only, never a value.
5. Multi-host: the person chooses the host of each agent.

An import of Open Factory Spec files only if others use it: on 2026-12-10 it is a few days old and Warp's product is the only one it names. Its workers are close to our agent types.

Related: F133, F148.
