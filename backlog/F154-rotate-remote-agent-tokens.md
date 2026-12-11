# F154 — Rotate a remote agent's tokens

**Status:** Done
**Type:** Feature
**Created:** 2026-12-11

## Description

A remote agent has two bearer tokens in the vault (`remoteTokenNames`: the one this host presents to the agent, and the one the agent presents to this host). Today the only way to change them is to delete and re-create the agent.

## Why It's Needed

A token that may have leaked must be replaceable without losing the agent, its history and its identity.

## Business Case

Platforms that run remote agents (for a company) need a rotation they can call: by the owner or by their system pass.

## Implementation Plan

A route for one remote agent that mints new tokens, gives them once to the caller to place on the agent's machine (as create does), and keeps the old ones valid until the agent has used the new ones (or a deadline), then retires them. Both the Next route and the headless router. Governance: the same gate as `secret.grant`.
