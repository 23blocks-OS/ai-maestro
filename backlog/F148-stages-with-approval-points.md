# F148 — Task stages that stop for a person at set points

**Status:** Todo
**Type:** Feature
**Created:** 2026-12-10
**Requested by:** Juan, 2026-12-10, after reading the Open Factory Spec (https://github.com/warpdotdev/open-factory-spec, v0.1, MIT)

## Description

A kind of work (for example: fix a bug, publish a post) has a list of stages and the rules to move between them, written once. A task card follows them: plan, build, review. A stage can have an approval point: the card stops there until a person answers, and the answer decides the next stage.

F141 gives a card its stages and shows progress. This item adds the rules between the stages and the approval points.

## Why It's Needed

Today the order of the work, and when to ask a person, is up to each agent and its instructions. The person cannot set "always show me the plan before a database change" in one place and trust that it holds.

## Business Case

The operator decides where they look, and the agents do the rest without asking. This is what lets a person give bigger work to a team of agents.

## Implementation Plan

1. F141 first: stages on a card.
2. A template for a kind of work: stages, the rule for each next stage in plain words, and the approval points. The operator edits it in the UI.
3. An approval point uses F118: the policy says who may answer. The server holds the card; the agent cannot move it past the point itself.
4. The person answers on the dashboard or the phone; a held card shows as "Waiting on you".

The Open Factory Spec calls these blueprint, stages and gates. Its gates do not say who may approve or how that is proven; ours must. Open question: does the approval message need a term in AMP first (protocol first)?

Related: F141, F118, F076, F139.
