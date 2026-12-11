# F149 — Scores for finished work, by a second agent

**Status:** Todo
**Type:** Feature
**Created:** 2026-12-10
**Requested by:** Juan, 2026-12-10, after reading the Open Factory Spec (https://github.com/warpdotdev/open-factory-spec, v0.1, MIT)

## Description

A second agent grades a sample of finished cards against written rules (for example: "the change does only what was asked, and the tests ran"). Each grade has its reason. The operator sees the scores over time, per agent and per kind of work.

F139 is the checker for one task, before it is called done. This item is the measure over many tasks, after they are done.

## Why It's Needed

A change of model, instructions or skill can make the work worse and nobody sees it for weeks. There is no number today.

## Business Case

The operator can see that a change helped or hurt, and can show that the work of the agents is good. It also says when a cheaper model is good enough.

## Implementation Plan

1. The rules: a text with the labels and the pass mark, per kind of work. The operator writes it; we ship one example.
2. The sample: a share of the cards that moved to done, set by the operator. Scoring costs tokens, so it is off by default.
3. The grader gets the card and the result, not the claims of the agent that did the work (the F139 rule).
4. The score and its reason on the card, and a trend per agent.
5. Check the grader: a person grades some of the same cards, and we compare.

Not included: replaying old tasks to compare models (the spec calls it benchmarks). Later, if the scores prove useful.

Related: F139, F141.
