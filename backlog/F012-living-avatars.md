# F012 — Agents that look alive (animated avatars)

**Status:** Blocked (paused 2026-12-01: stabilisation first, no new work until the fixes from the architecture review ship). Before: (free path shipped; Veo blocked on a paid key)
**Type:** Feature
**Created:** 2026-09-23

> The talking face in calls (lip-sync, visemes, photoreal avatars) moved to F060 (V2) on 2026-11-02. This item keeps the state loops.

## Description

Each agent's avatar becomes a short seamless loop that matches its live state,
the way Meta's Muse shows a working agent "typing away on a laptop":
idle (breathing, blinking), working (looking down at a screen, typing out of
frame), waiting for you (looking at the camera), asleep (hibernated, eyes
closed). Loops live in the agent's directory, so they move with the agent.

First three: Titania (23blocks-iac, `women_62.png`), Lola (pas-lola on
mini-lola, `women_43.png`), Jarvis (`23blocks-api-jarvis`, label Zaiden,
`men_39.png`; crop its white frame).

## Status (2026-09-23, evening)

- **Free path works (LivePortrait, local):** idle / working / waiting loops for
  Titania, Lola and Jarvis, rendered on the M4 Max (~90 s per clip), 384 px,
  8 s seamless (forward + reverse), 60-120 KB each; installed in each agent's
  `avatar/` folder. Recipe: `scripts/avatars/liveportrait-loops.sh`.
- **Shipped in the app (v0.44.0):** `LiveAvatar` plays the loop for the agent's
  state in the sidebar, the favourites strip and the shared tab header; agents
  without loops get CSS life (breathing, state ring, dimmed when asleep).
- **Still open:** "sleeping" (no sample driver closes the eyes; shows the
  dimmed still); "working" is a calm head motion, not typing hands (Veo would
  do better); a UI to generate loops per agent.

## Status (2026-09-23, Veo)

- **Prepared, never run:** `scripts/avatars/generate-veo-loops.mjs`. Veo 3.1
  Lite via the Gemini API (`predictLongRunning`), image-to-video, the portrait
  as both first and last frame for a seamless 4 s loop, 9:16 input (portrait at
  the bottom, the photo's own backdrop edge stretched above it: flat padding
  showed as bands, a blurred copy as ghost faces), cropped back to a 512×512
  square, audio stripped. 4 states × 3 agents = 12 clips.
- **Blocked on:** a Gemini API key with billing (Veo has no free tier). Key goes
  to `~/.aimaestro/gemini.key` (0600) from the user's own terminal, never chat.
  Get it at https://aistudio.google.com/apikey and set up billing on its project.
- Plan: generate Titania idle first, review quality, then the rest.

## Principle: precompiled, never real time

Most machines (hosts, laptops, phones, tablets) cannot generate these in real
time, and must not have to. Loops are **rendered once, offline, on a machine
that can** (an Apple Silicon Mac with LivePortrait, or a video API), then
stored as plain MP4 files in the agent's directory. Everything else only
**plays** them: 384 px, 60-120 KB, looped like a GIF, cached by the browser.
Hosts only store and serve files; agent export/transfer carries the `avatar/`
folder (v0.44.1), so a moved agent keeps its face without re-rendering.
Future "generate loops" UI should route the job to a capable machine in the
mesh, never run it on the agent's host by default.

## Why It's Needed

"I want those agents to look alive." Agents are presented as employees with a
face; a face that reacts to what the agent is doing makes the fleet readable at
a glance and makes the product feel alive (Meta Muse, OpenMuse set the bar).

## Business Case

Highly visible, demo-able differentiation for low cost (a few dollars of video
generation per agent, once; regenerated only when the look changes).

## Implementation Plan

1. Run the script (above) once billing exists; review.
2. Serve loops per agent (`/api/agents/:id/avatar/:state`, from the agent dir).
3. `<LiveAvatar>` component: plays the loop for the agent's state (working /
   waiting / permission / hibernated, already known from hooks), falls back to
   the still image; used in the sidebar, the shared header, team views.
4. Free interim: CSS/SVG live status around the still avatar (breathing, state
   ring, typing badge, sleep overlay).
