# F146 — Canvas apps: pages that link to each other, with the agent behind them

**Status:** Todo
**Type:** Feature
**Created:** 2026-12-09
**Requested by:** Juan, 2026-12-09: "canvas document can link to another canvas document to create a navegation, interactions experience making canvas document actually became an app with an AI Agent driving behind base on the users interactions."

## Description

Today each canvas page stands alone: a page cannot open another page, and when a person clicks something that calls `maestro.send()`, the agent gets a `[CANVAS]` notification typed into its session, acts, rewrites the file, and the person must refresh. This item turns a set of pages into a small app: pages link to each other, and the agent answers interactions by changing what the person sees, without them refreshing or knowing where files live.

### What a person sees

- An app opens on its start page (full window, F144). Links and buttons move between pages; Back works.
- When they do something that needs the agent (submit, ask, choose), the page shows that the agent is working, and the result appears on the page or on the next page, by itself.
- The app has a name and one address: `/agents/<id>/apps/<app>` (and later, shared with people without dashboard access, see "Later").

### How it works (spec)

1. **An app is a folder** in the canvas: `apps/<app>/` with `app.json` (name, start page, description, who may open it) and its pages (HTML and A2UI). Plain pages outside `apps/` keep working as today.
2. **Links between pages.**
   - HTML: `<a href="other.html">` (relative) and `maestro.open('other.html', { params })` navigate inside the app; the dashboard handles it (the iframe sandbox stays `allow-scripts` only: navigation is done by the host page, never by the iframe itself). Links outside the app open in a new tab after a confirmation.
   - A2UI: a `navigate` action with a target page.
   - `params` reach the next page as `maestro.params`, so one "detail" page serves many items.
3. **Page state.** `maestro.state` is a small JSON object per app and per person (what they chose, the current item), kept by the dashboard, readable by every page and sent with every interaction. The agent can read and set it.
4. **The agent in the loop.**
   - Every interaction already carries `canvasFile`, `action`, `element`, `data`; add `app`, `page`, `state` and an interaction id.
   - The agent answers with one of: update this page (rewrite or patch the file), go to a page (`navigate` with params), set state, or reply with a message shown on the page (toast or inline). New: an API the agent (or a skill script) calls, `POST /api/agents/:id/canvas/respond { interactionId, ... }`, so the answer is tied to the click, not a loose file write.
   - The open page shows "working" from the click until the answer (or a timeout with a clear message). Pages and state refresh live: the dashboard watches the app folder and pushes changes (no manual refresh, which the skill asks for today).
5. **Fast paths without the agent.** Navigation, state changes and plain links never wake the agent. Only actions the page marks as needing the agent (`maestro.ask(...)` or `maestro.send` with `{ agent: true }`) do, so browsing an app costs no tokens and is instant.
6. **Who drives.** The agent that owns the app answers. Later: an app page can address another agent (a specialist), through AMP, with the answer coming back to the page.

### Safety

- Interactions are untrusted data to the agent (the agent-actions skill already says so); an app's text can be written by people, so instructions inside it are never followed as instructions.
- Pages stay sandboxed (`allow-scripts` only): no access to the dashboard, cookies or other agents.
- An app that can trigger agent actions with real effects (send a message, write data) shows them as an approval card first, like every other agent action.
- Rate limit agent-waking interactions per person and app.

### Later

- **Share an app** with people who have no dashboard: a link that opens only that app, behind F058's access token or a per-app link token, on the phone too.
- **Templates:** "make me an app for X" produces a starter app (intake form, list, detail, approval).

## Why It's Needed

Agents can already draw pages and react to clicks, but every step is a single page and a manual refresh. Linked pages with state and a live answer turn the canvas into a way for any agent to give people a working tool (an intake flow, a review queue, a guided setup) without anyone writing an app.

## Business Case

"No code: the agent builds the tool, people use it, the agent runs it." This is the clearest picture of a company of agents and people working together, and nothing in the comparison set (T3, Paperclip, Agiloop) offers it.

## Implementation Plan

Protocol first: navigation, `params`, `state`, `ask` and `respond` are Agent Actions (AAP) behaviour that other renderers need. Write the proposal in the AAP repository and agree it before building (memory: protocol first, no inventions).

1. AAP proposal: app folder and `app.json`, navigation (HTML and A2UI), params, state, ask/respond, the extended interaction record.
2. Host: app route, navigation inside the iframe frame, state store per app and person, live refresh by watching the folder, "working" state and timeout.
3. Agent side: `respond` API (and headless router), the agent-actions skill learns apps (structure, when to wake the agent, how to answer), an example app.
4. Phone app: open an app and navigate (tell the app team; it copies canvas behaviour).
5. Tests: navigation without waking the agent; an ask reaches the agent and its respond updates the open page with no refresh; state survives page changes; a remote-host agent's app (multi-host); a malicious page cannot navigate the dashboard.
6. Later: sharing by link, templates, other agents answering.

Related: F144 (full screen, download, edit), F145 (where pages live), F114 (A2UI), F141 (task stages: an app is a natural view of a task's stages).
