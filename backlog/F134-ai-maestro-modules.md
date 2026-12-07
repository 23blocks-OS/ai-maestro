# F134 — AI Maestro Modules: one contract for features that plug in

**Status:** Done (0.107.50: all three phases; spec docs/SPEC-MODULES.md)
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

## Shipped (0.107.50, 2026-12-02)

- One loader (`lib/modules.mjs`) and host API v1 (`lib/module-host.mjs`) replace `lib/jarvis-module.mjs` and
  `lib/meetings-module.mjs`. Extension points: routes, lifecycle, deviceKeys, agentTypeParts, capabilities, services.
- Our modules: jarvisbot 1.5.0 (`host.agentParts`), meetings 1.0.0 (off `app(rel)`, reports its capabilities),
  org-brain 1.0.0 (`services`). An end-to-end load with the real loader and host API passed; so did the old contract
  for folders without a manifest (kept for one release).
- Settings → Modules, `GET/POST /api/modules`, the doctor's `modules` check, `aimaestro-agent.sh module list|add`
  (plugin 1.19.43), `module-kit/fake-host.mjs`, and the public MIT example
  https://github.com/23blocks-OS/aimaestro-module-example (installed from GitHub and loaded in a test).
- 0.107.51: modules added from a repo stay pinned (update-aimaestro.sh pulls only branch checkouts); check, update and
  remove in Settings, the API and the CLI (plugin 1.19.44).
- 0.107.52: the old-contract loader for folders without a manifest is gone (every host had the manifests).
- Decisions of 2026-12-02 (spec section 11), all shipped: agent types name the modules they need (0.107.54); module UI
  is the module's own page, framed in Settings, and AI Maestro's face comes through `host.ui.faceScript()` (0.107.55,
  meetings 1.1.0); `license` in the manifest and the public list 23blocks-OS/aimaestro-modules (0.107.57).
- Left open: the `feeds` and `programs` points (no module needs them yet), a website page for the list.
