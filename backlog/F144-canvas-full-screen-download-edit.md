# F144 — Canvas pages: full screen, download, and editing

**Status:** In progress (full screen, download, print and edit level 1 shipped in v0.107.87; levels 2 and 3 undecided)
**Type:** Feature
**Created:** 2026-12-09
**Requested by:** Juan, 2026-12-09: "canvas documents, i need to be able to make them use the whole screen, download, them or edit them (edit could be complicated, lets think that carefully)."

## Description

A canvas page today shows only inside the agent's Canvas tab (`components/CanvasPanel.tsx`), next to the file list. There is no way to give it the whole screen, to take a copy out, or to change it except by asking the agent. Three parts, in order of size:

1. **Full screen.** A button on the open page shows it alone: first the whole browser window (the page fills the viewport, the file list and agent chrome hidden, Esc or a small corner button returns), then the browser's real full screen (`requestFullscreen`) as a second click. A URL opens a page directly in full-window mode, for example `/agents/<id>/canvas/<path>?view=full`, so a page can be bookmarked, put on a kiosk or a second monitor, and shared with someone on the same network. Works on the phone app too (the app shows it edge to edge).
2. **Download.** A button saves the page as the person will use it:
   - HTML page: one `.html` file that opens offline, as shown (it is already self-contained by the canvas rules: inline CSS, JS and images). `maestro.send()` calls do nothing in the downloaded copy, with no error.
   - A2UI page: the `.a2ui.json` file, and "Save as HTML" that renders it into a static page.
   - "Print / Save as PDF" through the browser's print dialog, with a print stylesheet that hides controls.
   - A folder of pages (see F146): download as a `.zip` with its links kept relative.
3. **Edit.** The hard one; see "Editing, carefully" below.

## Why It's Needed

Canvas pages are reports, dashboards, explainers and forms that people look at and share. A page squeezed into a side panel is hard to present, a page that cannot leave AI Maestro cannot be sent to a client or kept, and a small wrong number means another round with the agent.

## Business Case

Pages are the agent's visible output for non-technical people (the "company of agents and people" story). Presenting, sending and correcting them is what makes them a deliverable, not a preview.

## Editing, carefully

The page belongs to the agent; it may rewrite the file at any time, and an HTML page is code. So editing must not fight the agent, must not let a person inject script into a page others open, and must keep history.

Three levels, each useful alone. Build 1 first; decide on 2 and 3 after using it.

1. **Ask for a change on the page (no direct edit).** Select text or an element on the page, type what should change ("this total is wrong, it is 4,200"), and send. It reaches the agent as a canvas interaction (`maestro.send('edit-request', ...)` from an overlay the dashboard adds, with the element's text and a CSS path) and the agent edits its own file. Safe, keeps the agent as the only writer, and works for HTML and A2UI. This covers most real edits (wrong number, wording, add a row).
2. **Edit text in place.** An "Edit text" mode makes the page's text nodes editable (no structure, no attributes, no script). Save writes a new version of the file with only text nodes changed (checked server-side by comparing the two DOMs: anything other than text changed is refused). The agent gets a `[CANVAS]` note that the person edited the page, with a diff, so it does not overwrite the change on its next write. A2UI pages: text fields of components, same rule.
3. **Edit the source.** A code editor on the file for people who want it (HTML/JSON), behind a per-host setting, off by default. The saved page runs in the same sandbox (`allow-scripts` only), so it cannot reach the dashboard, but it can mislead people who open it: show "edited by <person>" on pages changed this way.

Rules for every level:
- **One writer at a time.** Saving checks the file's version (hash or mtime) from when editing started; if the agent changed it meanwhile, show both and let the person choose, never overwrite silently.
- **History.** Every save, by a person or the agent, keeps the previous version (F090, version history, covers canvas: a git repository in the canvas folder is the simplest form). "Undo my edit" and "show what the agent changed" come from it.
- **Who edited.** The page records the last editor (person or agent) and the time, shown in the file list.

## Implementation Plan

1. Full window and real full screen in `CanvasPanel.tsx`; the `?view=full` route; the phone app view (tell the app team: it copies canvas behaviour).
2. Download: HTML as is; A2UI JSON and static render; print stylesheet. The server route `GET /api/agents/:id/canvas/download?file=` (and the headless router) with `Content-Disposition`.
3. Edit level 1: overlay to pick an element and send an `edit-request` interaction; the agent-actions skill learns to handle it (edit the file, reply in chat).
4. Version history for the canvas folder (with F090).
5. Decide on levels 2 and 3 with Juan after level 1 is in use.
6. Tests: download a page with maestro.send and open it offline; an edit request reaches the agent; a version conflict is shown, not overwritten; a remote-host agent's page (multi-host).

Protocol: the `edit-request` action and the "who edited" record are page-level behaviour other AAP renderers need too: propose them in the Agent Actions protocol (agentactions.org) first.

Related: F145 (where pages live), F146 (pages that link), F090 (version history), F114 (A2UI).
