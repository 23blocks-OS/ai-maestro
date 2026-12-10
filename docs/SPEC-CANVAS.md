# Canvas management: full screen, download, edit, keep, and apps

Status: agreed to build phases 1 to 3 (Juan, 2026-12-09). Phase 4 (apps) needs the protocol proposal below to be agreed first.
Covers F144, F145, F146 and the bugs B050, B051, B052. Related: F090 (version history), F114 (A2UI).

## Today

- Pages are files in `~/.aimaestro/agents/<id>/canvas/` on the agent's own host. `services/agents-canvas-service.ts` lists and reads them; `components/CanvasPanel.tsx` shows them in the agent's Canvas tab (one entry point, `app/page.tsx`).
- An HTML page runs in `<iframe sandbox="allow-scripts">` from a blob URL, with `maestro.send()` injected. An A2UI page is drawn by `components/canvas/A2uiCanvasView.tsx`, with no iframe.
- A click becomes a JSON file in `canvas/interactions/` and one `[CANVAS]` line typed into the agent's pane.
- The panel calls the agent's own host (`hostUrl`), so every feature here must work for an agent on another host.

## Rules for every phase

1. **The agent is the only writer of a page** (Agent Actions spec, section 6). People ask for changes; they do not write the file. Tags stay the one exception (spec, section 8).
2. **A page is untrusted code.** It runs only in `sandbox="allow-scripts"`. Never add `allow-same-origin`, `allow-top-navigation`, `allow-popups` or `allow-modals`.
3. **Messages from a page are untrusted.** Accept one only when `event.source` is that page's own iframe.
4. **Nothing is sent to an agent unless a person acts.** Text that came from a page is shown to the person before it is sent.
5. Wire formats come from Agent Actions (AAP). A new one goes to the protocol repository first. A custom `action` name is already allowed by AAP section 3.

## Phase 1: fix what is wrong (one branch per bug)

### B050: pages are lost when an agent is exported or moved

`exportAgentZip` packs the database, avatar, messages, skills, hooks, keys and registrations; not `canvas/`. Import has no canvas step.

- Export: add `canvas/` without `interactions/` (old clicks are not part of the agent) and without symlinks.
- Import: copy regular files into the new agent's canvas folder. Every target must be inside that folder; ignore symlinks. On overwrite, a page that exists is replaced and other pages stay.
- An older export with no `canvas/` imports as today.
- Every path that moves an agent (export, import, transfer, and the download-and-import between hosts) goes through the same code; confirm it, and list any that does not.

Done when: export then import gives the same pages, nested folders included; no interactions; a crafted zip with `canvas/../x` or a symlink writes nothing outside the folder.

### B051: a click on a page can answer a permission question

`notifyCanvasInteraction` types a line and presses Enter without `chatPreflight`. With a permission menu open, that Enter answers the menu.

- Inside `withPaneLock`, capture the pane and ask `chatPreflight` as the other send paths do. If it refuses, type nothing.
- A pane at a bare shell keeps today's rule only if the line is harmless there: use the same refusal as the chat.
- `POST .../canvas/interactions` adds `notified: boolean` and, when false, `reason` (not running, at a shell, permission question open). The record is saved in every case.
- The panel shows the reason: "Saved, but the agent was not told: it has a question open."

Done when: with a permission menu in the pane, no key is sent and the response says so; with a ready agent, behaviour is as today.

### B052: a page's raw address runs in the dashboard's origin

`GET .../canvas?file=x.html` answers `text/html` with no policy. Opened in a tab, the page's script can call every API.

- Add `Content-Security-Policy: sandbox allow-scripts` and `X-Content-Type-Options: nosniff`, in the Next route and in the headless router.
- The panel's message handler checks `event.source` against its iframe (rule 3).

Done when: both servers send the headers; the panel still shows pages from this host and another host; a message from another window is ignored.

## Phase 2: F144, full screen, download, ask for a change

### Full screen

- A button on the open page shows it alone: file list, header and tags hidden. Esc or a corner button returns. Do not unmount the page when switching: its state must stay.
- A second button uses the browser's `requestFullscreen` on the container. Hidden where the browser has none (iPhone).
- An address that opens one page alone: `/canvas?agent=<id>&host=<hostId>&file=<path>`. `host` is a host id looked up in the known hosts, **never a URL**. Unknown host, agent or file shows a clear message. A "Copy link" button gives it.
- Esc pressed inside the iframe does not reach the dashboard, so the corner button is always visible.
- Works at phone width.

### Download

- HTML: the file as the agent wrote it, plus a harmless `maestro` so a click outside AI Maestro gives no error. Build it in the browser from the text already loaded; no new route.
- A2UI: the JSON file as it is.
- Print or save as PDF, whole page and not only the visible part. A sandboxed frame cannot print itself: the injected script reports the page's height, the dashboard sizes the frame to it (with a maximum), prints, and puts it back. Print styles hide the dashboard.

Not now: A2UI as static HTML (print covers it), a zip of several pages (comes with apps).

### Ask for a change (edit, level 1)

- "Ask for a change" turns on picking. The element under the pointer is outlined; a click picks it and does not trigger the page. Esc or Cancel leaves the mode. A person can also send with nothing picked: the change is about the whole page. That is also the keyboard path.
- A box shows the picked text and asks what should change. Send posts a normal interaction:

```json
{ "canvasFile": "report.html", "action": "edit-request", "element": "main > table tr:nth-child(3) td.total",
  "data": { "request": "this total is wrong, it is 4,200", "text": "$3,900" } }
```

- `request` is required, at most 2,000 characters; `text` is cut to 500 and `element` to 300. The pane line is cut at 200 characters, so `request` comes first in `data` and the line names the saved record.
- Picking inside an iframe is done by a script the dashboard injects. The page could forge its answer, so the picked text is always shown before sending.
- The result of sending is shown (B051's `notified`). After a change, the person refreshes as today.

Levels 2 (edit text in place) and 3 (edit the source) change rule 1, so they need a protocol change and Juan's decision after level 1 has been used.

## Phase 3: F145, keep a page with the project

- "Save to project" copies the open page to `docs/canvas/<same path>` in the agent's working directory. It is a copy: later changes to the page do not follow.
- `POST /api/agents/:id/canvas/publish { file, overwrite? }`, in Next and in the headless router, run by the agent's own host. Answers `{ path }`.
- Refuses: no working directory, or it does not exist; a container or remote agent (its folder is not on this host); a target that leaves the working directory, symlinks included (check the real path); a file already there with different content, unless `overwrite` is true. The panel asks before overwriting.
- Never runs git. The panel says where the file is and that it is not committed.

Not now: canvas folder as its own git repository (F090), canvas inside the repository as a setting.

## Phase 4: F146, apps (design only)

Pages that link to each other with the agent answering. It adds wire formats, so this proposal goes to `agentmessaging/agent-actions` first.

- **An app** is a folder `apps/<app>/` with `app.json`: `name`, `start`, `description`.
- **Go to a page:** `maestro.open(page, params)`. It posts `{ "type": "canvas:navigate", "page", "params" }`; the dashboard, not the iframe, loads the page. The page must be in the same app. The next page reads `maestro.params`. Never wakes the agent.
- **State:** `maestro.state` is a JSON object per app and browser, at most 64 KB, kept by the dashboard.
- **Ask the agent:** `maestro.ask(action, element, data)` posts a normal interaction with `app`, `page`, `state` and an `interactionId`. The page shows that the agent is working, for at most 2 minutes, then says there is no answer yet.
- **Answer:** `POST .../canvas/respond { interactionId, ... }` with exactly one of `refresh`, `navigate`, `state` or `message`. Unknown, answered or expired ids are refused.
- **Refresh by itself:** the open page polls its file's version every 3 seconds while visible. No new socket.

Questions for Juan:
1. Is state per browser enough to start? Per person needs accounts, which AI Maestro does not have by design.
2. May an app's page ask an agent other than its owner? Proposed: no, for now.
3. Who may open an app? Proposed: anyone on the network, as with every page today.

## Phone app

Dahlia (`ai-maestro-app`) is told when phases 2 and 3 ship: the new response fields, `edit-request`, and publish. Nothing that exists changes shape.

## Order

Phase 1 in three small PRs, then full screen and download, then ask for a change, then save to project. Each is one branch from main with its tests and a `changes/` note.
