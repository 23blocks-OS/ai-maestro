# F134 — AI Maestro Modules: one contract for features that plug in

**Status:** Todo (spec drafted for review: docs/SPEC-MODULES.md)
**Type:** Feature
**Created:** 2026-12-02

## Description

Make one contract for code that adds features to AI Maestro: a manifest (`aimaestro-module.json`), one loader, a
versioned host API given to the module (`createParts(host)`), and named extension points (routes, lifecycle, device
keys, agent-type parts, capabilities, mesh feeds, services; later programs and Settings panels). Our own modules move to
it first (jarvisbot, meetings, org-brain), then the contract, a fake host for tests and an example module are made
public. The design is in `docs/SPEC-MODULES.md`.

## Why It's Needed

Juan, 2026-12-02: "we need to define very carefully the extensibility points for ai maestro and the agent frameworks.
so people, including our own teams can extend ai maestro features ... we are going to be very noisy about all the new
expand capabilities starting by our own projects."

Today each module plugs in its own way. The Jarvis module gets a proper set of host services, but the meetings module
gets `app(rel)` and imports 17 internal AI Maestro files by path, so a rename in the core breaks meetings without any
test failing. org-brain is loaded by meetings, and AI Maestro does not know it exists. Capabilities, mesh feeds and
agent programs are lists in the core that a module cannot add to. Nobody outside this repo could build a module today
without reading the core.

## Business Case

- Our teams build features (meetings, the cerebellum, brains) without touching the core or breaking each other.
- Other people can extend AI Maestro, which grows the ecosystem around the open protocols.
- A host owner sees what is installed and why it does or does not run.
- A clear story for announcements: each of our modules is a public proof that the contract works.

## Implementation Plan

1. One loader and manifests for jarvisbot, meetings and org-brain; Settings → Modules, `GET /api/modules`, a doctor
   check. No change in behaviour. Effort: M.
2. Host API v1; meetings off `app(rel)`; org-brain through `host.modules`; `capabilities` and `feeds` points. Effort: L.
   Touches the private module repos.
3. Public contract, fake host, MIT example module, `module add <repo>`; then `programs`, and `settings` after a
   decision. Effort: M.

Open decisions (spec section 11): Settings panels from modules, a public module list, licence guidance, and whether an
agent type plus its module is named a "framework".
