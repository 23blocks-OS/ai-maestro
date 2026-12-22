# AI Maestro — Backlog

Index of features and bugs. Each entry links to a detail file under [`backlog/`](./backlog/).

## Naming Convention

- **Features:** `F###-short-description.md`
- **Bugs:** `B###-short-description.md`
- IDs are zero-padded, sequential, and never reused.

## Status Legend

- `Todo` — Not started
- `In Progress` — Actively being worked on
- `Blocked` — Waiting on a dependency or decision
- `Done` — Shipped / merged
- `Wontfix` — Decided not to pursue
- `Superseded` — Replaced by another item or design
- `Moved` — Lives in another repository now
- `Proposed` — Written up, not yet agreed

## Features

- **F001** — [A shared filesystem agents and humans can both reach](./backlog/F001-shared-agent-filesystem.md) — `Superseded` (by F024, AFP)
- **F002** — [AWS Lambda MicroVM as an agent deployment mode](./backlog/F002-microvm-agent-deployment.md) — `Todo`
- **F003** — [Native iOS selection and paste in the terminal](./backlog/F003-ios-terminal-selection.md) — `Todo`
- **F004** — [Codex chat support (multi-provider transcript reader)](./backlog/F004-codex-chat-transcript.md) — `Done` (history+live+status; approval cards deferred, TUI-only)
- **F005** — [Warn when a host's AMP scripts drift from the fleet](./backlog/F005-host-amp-script-staleness.md) — `In Progress` (Doctor check 0.106.63, every host in Settings → Doctor 0.106.64; left: script hashes host to host)
- **F006** — [Memory cards and an entity graph (the agent summarizes its own memory)](./backlog/F006-memory-cards-entity-graph.md) — `Done` (v0.40.1)
- **F007** — [Measure whether recalled memory changes what an agent does](./backlog/F007-measure-memory-use.md) — `Todo`
- **F008** — [Lessons become skills (procedural memory)](./backlog/F008-lessons-become-skills.md) — `Todo`
- **F009** — [Corrections as their own kind of memory](./backlog/F009-memory-corrections.md) — `Done` (v0.43.0)
- **F010** — [Deliver AMP messages through Claude Code's own session inbox](./backlog/F010-cross-session-inbox-delivery.md) — `Todo`
- **F011** — [Each agent has its own browser, and you can watch it work](./backlog/F011-agent-browser.md) — `Todo`
- **F012** — [Agents that look alive (animated avatars)](./backlog/F012-living-avatars.md) — `In Progress` (loops and LiveAvatar in 0.44.0-0.44.1; open: Veo loops (needs a paid Gemini key), a sleeping loop, a generate-loops UI; untouched since 2026-09-23)
- **F013** — [Stall alarm: tell a human when an agent is stuck](./backlog/F013-stall-alarm.md) — `In Progress` (needs-you push 0.106.17, startup blocked 0.106.249, stall alarms for needs-you and no-progress; left: unconfirmed and unflushed wakes, webhook/AMP channels, Settings → Alerts)
- **F014** — [Ambiguity-aware restore: when unsure, do nothing](./backlog/F014-ambiguity-aware-restore.md) — `In Progress` (duplicate-start guards 0.106.34, 0.106.37; left: the ambiguous outcome and badge)
- **F015** — [AMP topics (channels) with replayable offsets](./backlog/F015-amp-topics.md) — `Todo`
- **F016** — [Context budget: agents compact before they get expensive](./backlog/F016-context-budget.md) — `In Progress` (status line 0.45.9, chat header hint 0.49.4; left: automatic compact, budget per agent)
- **F017** — [Research: prune stale tool output before a request is sent](./backlog/F017-context-pruning-proxy.md) — `Wontfix` (costs more than it saves; see docs/COST-OPTIMIZATION.md)
- **F018** — [Research: keep the intelligence, give the tool work to cheap models](./backlog/F018-cheap-models-for-tool-work.md) — `Wontfix` (output is 4–6% of cost)
- **F019** — [Effort per agent](./backlog/F019-effort-per-agent.md) — `Todo`
- **F020** — [No cold wakes on a large context](./backlog/F020-cold-wakes.md) — `Todo`
- **F021** — [Audit instructions that trigger extra actions](./backlog/F021-action-instruction-audit.md) — `Todo`
- **F022** — [Local models for small agents and AI Maestro's own background jobs](./backlog/F022-local-models.md) — `Blocked` (not ready yet; the gateway credential 0.106.189 already points an agent at a model host)
- **F023** — [Prompt-cache notes](./backlog/F023-prompt-cache-notes.md) — `Wontfix` (notes, low gain)
- **F024** — [Agent Files Protocol (AFP) and the agent-files skill, backed by Garage](./backlog/F024-agent-files-afp.md) — `In Progress` (phases 0-2 in 0.49.0-0.49.1; open: phase 3, spaces in Settings, a Files view, per-host keys; phase 4 hardening; untouched since 2026-10-05)
- **F025** — [The chat header shows what the terminal status bar shows](./backlog/F025-chat-header-parity.md) — `Done` (0.49.8)

- **F026** — [Agent runtime abstraction (Phase 0), and a Herdr evaluation](./backlog/F026-agent-runtime-abstraction-herdr.md) — `Done` (0.50.0; the Herdr phases are parked)
- **F027** — [Every message wakes its agent, on any host, with or without the server](./backlog/F027-reliable-message-wake.md) — `Done` (sweeper 0.49.9, on by default 0.50.0, doorbell 0.50.2; phase 3, one delivery path, deferred by the plan itself)
- **F028** — [Grok Build agents, and approval cards for Grok and Codex](./backlog/F028-grok-build-support.md) — `Done` (0.60.0; open items listed in the file)
- **F029** — [A test safety net for routes, headless mode and the hook](./backlog/F029-route-and-hook-safety-net.md) — `Done` (0.62.0)
- **F030** — [Reply to an earlier message in the chat (quote-reply)](./backlog/F030-reply-to-an-earlier-message.md) — `Todo`
- **F031** — [Stop advertising Aider; keep it launchable but deprecated](./backlog/F031-retire-aider-from-supported-agents.md) — `Done` (0.62.1)
- **F032** — [Stop claiming GitHub Copilot as a supported agent](./backlog/F032-stop-claiming-github-copilot.md) — `Done` (0.62.1)
- **F033** — [A local secret vault: agents use credentials without the model ever seeing them](./backlog/F033-secret-vault-agents-use-without-seeing.md) — `Done` (CLI 0.63.0, mod 0.64.0, card 0.65.0, skill 0.66.0; per-agent scoping is F065)
- **F034** — [Compare Google's A2UI with the Agent Actions Protocol](./backlog/F034-compare-a2ui-with-agent-actions-protocol.md) — `Done` (covered by F114's research and prototype)
- **F035** — [Agents only write their own area: the outbox design (AMP delivery)](./backlog/F035-amp-outbox-delivery.md) — `In Progress` (server routes same-machine sends since 0.106.246; left: the outbox itself, sandboxed Codex (#555))
- **F036** — [Pi and OpenClaw: from "runs in the terminal" to real support](./backlog/F036-pi-and-openclaw-support.md) — `In Progress` (Pi: launch 0.67.4, chat 0.78.0, model turn 0.106.5, messaging 0.106.9; open: OpenClaw transcript reader and an end-to-end check, the Pi extension on a live session, website listing)
- **F037** — [Let the SQL skill change data, but only with a person's approval](./backlog/F037-sql-writes-with-approval.md) — `In Progress` (write door 0.68.0, chat card 0.79.0, Claude Code mod 0.81.0; open: one live write against a real staging database)
- **F038** — [GitHub Copilot CLI: from "runs in the terminal" to real support](./backlog/F038-github-copilot-cli-support.md) — `In Progress` (launch 0.68.1 to ask_user card 0.104.0; left: an end-to-end test with a login, getActivity, skills, AMP for Copilot)
- **F039** — [A way back in: an `ai-maestro` command, a desktop launcher and a PWA](./backlog/F039-desktop-launcher-and-pwa.md) — `Done` (0.77.0)
- **F040** — [Waking and creating agents: launch options declared per tool, one-click wake](./backlog/F040-wake-and-create-ux-launch-options.md) — `Done` (0.76.0)
- **F041** — [Windows without WSL: can psmux stand in for tmux?](./backlog/F041-windows-native-with-psmux.md) — `Done` (0.107.8; plugin and AMP/AID scripts 0.107.9)
- **F042** — [Who may message whom: a policy on every send, with a reason on every denial](./backlog/F042-send-path-policy-with-reasons.md) — `In Progress` (phases 1-2 0.106.222-0.106.229, ask approvals, governance actions 0.106.239; left: a rule editor, a who-reaches-whom view, device/wake/task actions)
- **F043** — [Pairing with another person's AI Maestro: invite codes, held senders, visible delivery state](./backlog/F043-federation-between-people.md) — `Todo` (idea from lolad; builds on F035)
- **F044** — [Agent lifecycle and isolation: ideas from lolad to check against what we have](./backlog/F044-agent-lifecycle-and-isolation-ideas.md) — `In Progress` (checklist; items 3, 5, 6, 8 done)
- **F045** — [A tmux self-check: run our exact tmux calls against any tmux binary](./backlog/F045-tmux-self-check-and-conformance-suite.md) — `Done` (0.107.8: `node scripts/tmux-selfcheck.mjs`)
- **F046** — [Plugin build: lock the upstream commits and show what changed](./backlog/F046-plugin-build-lock-file-and-upstream-diff.md) — `Todo`
- **F047** — [Dependency hygiene: Node end of life, scheduled audit, npm supply chain](./backlog/F047-node-eol-and-dependency-hygiene.md) — `In Progress` (Node 24 and engines done; left: EOL warning, weekly audit, --ignore-scripts)
- **F048** — [A security status view per host](./backlog/F048-host-security-status-view.md) — `Todo`
- **F049** — [Claude Code on Google Vertex AI, with the host's own login](./backlog/F049-claude-code-on-vertex-setup.md) — `In Progress` (script and tests in 0.106.10; open: a run on a real host, the messaging profile in the Wake dialog)
- **F050** — [Voice and video with agents: the five stages, the pipeline and the providers (umbrella)](./backlog/F050-agent-initiated-voice-calls-umbrella.md) — `In Progress` (umbrella; V1 is F059; parts of V2-V4 in the meetings module)
- **F051** — [Call lifecycle and coordinator (#697, #701, #709)](./backlog/F051-amp-rtc-call-lifecycle-and-coordinator.md) — `Wontfix` (merged into F059)
- **F052** — [Real-time audio: media adapter and browser microphone (#698, #705, #710)](./backlog/F052-voice-media-adapter-and-browser-audio.md) — `Wontfix` (merged into F059)
- **F053** — [An agent's call rings a locked iPhone (#699, #707)](./backlog/F053-incoming-agent-call-on-iphone.md) — `Wontfix` (merged into F059)
- **F054** — [Shared voice rooms for people and agents (#703)](./backlog/F054-voice-rooms-in-zoom-view.md) — `Wontfix` (split into F061 and F062)
- **F055** — [Call interoperability and failure tests (#700)](./backlog/F055-amp-rtc-interoperability-tests.md) — `Wontfix` (folded into each stage)
- **F056** — [The AMP-RTC protocol drafts (agentmessaging/protocol #22-#24, #26-#31)](./backlog/F056-amp-rtc-protocol-drafts.md) — `Blocked` (until V1 runs a real call)
- **F057** — [A directory of humans, owned by hosts the way agents are](./backlog/F057-humans-directory.md) — `In Progress` (steps 1-4 nearly done; left: dashboard chat is not attributed to a person)
- **F058** — [Optional access token for instances exposed to the internet (experiment)](./backlog/F058-optional-access-token-internet.md) — `Done`
- **F059** — [V1: A voice call with an agent](./backlog/F059-v1-voice-call-with-an-agent.md) — `In Progress` (own voice, verified caller, ringing 0.107.24; left: live audio in one-to-one calls, /api/voice/sessions)
- **F060** — [V2: The agent's face in a call (FaceTime with an agent)](./backlog/F060-v2-avatar-in-calls.md) — `In Progress` (the face in meeting rooms; left: visemes, avatar provider, AI label)
- **F061** — [V3: An audio conference with people and agents](./backlog/F061-v3-audio-conference-people-and-agents.md) — `In Progress` (built in the meetings module; left: person ids, privacy rules)
- **F062** — [V4: Video meetings in AI Maestro (our own Zoom)](./backlog/F062-v4-video-meetings-our-zoom.md) — `In Progress` (video room in the meetings module; left: terminal tile, state on tiles, phone limits)
- **F063** — [V5: Agents join real Zoom, Google Meet and Teams meetings](./backlog/F063-v5-agents-in-zoom-meet-teams.md) — `Todo` (backlog)
- **F064** — [V6: Real telephony, each agent has its own phone number](./backlog/F064-v6-real-telephony-agent-phone-numbers.md) — `Todo`
- **F065** — [Secrets with a scope (agent, host, organization) and permissions](./backlog/F065-scoped-secrets-shared-across-org.md) — `In Progress` (own keys in the vault (B020); left: scopes and the Secrets page)
- **F066** — [Audit trail: what each agent did, who authorized it, and under which rules](./backlog/F066-audit-trail-who-did-what-who-authorized.md) — `Todo` (spec drafted; slice 1 as an experiment; foundation for F067)
- **F067** — [Agent governance: profiles, protected rules, escalation and a weekly check](./backlog/F067-agent-governance-profiles-and-checks.md) — `Todo` (from Jaime's helpdesk deployment; the mode limit exists as F118 agent.mode)
- **F068** — [An agent hands its work to subagents so it can answer a call fast](./backlog/F068-agent-delegates-work-to-answer-calls.md) — `Superseded` (by the cerebellum, F100)
- **F069** — [Doctor: one page that checks agents, hosts and installs, and offers the fix](./backlog/F069-doctor-fleet-health-checks.md) — `Done` (server 0.106.63, page 0.106.64, CLI 0.106.70; the phone part belongs to ai-maestro-app)
- **F070** — [Notify a person when a long action finishes, and when an agent has a result](./backlog/F070-notify-long-actions-and-agent-results.md) — `Todo` (idea to shape)
- **F071** — [Doctor: check the agent programs on each host (Claude Code, Codex, Pi, …)](./backlog/F071-doctor-agent-programs-check.md) — `Done` (0.106.69)
- **F072** — [Create agent: show which programs each host can run, then offer to install the missing ones](./backlog/F072-create-agent-program-availability-and-install.md) — `Done` (phase 1 since F040; Install button in 0.106.70)
- **F073** — [Hibernate idle agents by rule, and wake them for a message or a task](./backlog/F073-auto-hibernate-idle-agents.md) — `Done` (0.106.254-0.106.259; CLI flags in plugin 1.19.42)
- **F074** — [A person sees only the organizations they belong to, and can hide one](./backlog/F074-people-see-only-their-orgs.md) — `Todo`
- **F075** — [First run creates an unnamed organization that every person and agent joins](./backlog/F075-first-run-creates-default-org.md) — `Todo`
- **F076** — [Tasks go to idle agents by themselves and come back for review](./backlog/F076-tasks-dispatched-to-idle-agents-into-review.md) — `Todo` (design first; #638, #779)
- **F077** — [A task records what was actually done (Result)](./backlog/F077-task-result-field.md) — `Done` (0.106.69, #776)
- **F078** — [Agent devices, phase 1: an agent's own computers and cameras, paired and usable from its session](./backlog/F078-agent-devices-pair-and-use.md) — `Done` (0.106.87; step 5 is F079)
- **F079** — [Agent devices, phase 2: move a device to another agent, or unassign it, from the dashboard](./backlog/F079-agent-devices-transfer-from-dashboard.md) — `Todo` (device-protocol #10 first; #789)
- **F080** — [Companion mode makes the phone one of the agent's devices](./backlog/F080-companion-mode-phone-is-a-device.md) — `In Progress` (phone as a small device in 0.106.99; waits for live media in ADP)
- **F081** — [An agent's devices follow it through export, import, moves and deletion](./backlog/F081-agent-lifecycle-carries-devices.md) — `In Progress` (export, import, move and delete done in B046; left: what a device shows while its agent hibernates)
- **F082** — [What a person says to a device reaches the agent](./backlog/F082-device-input-reaches-the-agent.md) — `Done`
- **F083** — [The agent and the person can see the active device, and jump](./backlog/F083-active-device-visible-and-jump.md) — `Done` (jump and Active marker in 0.106.84; the hook line and the device label on cards and headers, plugin 1.19.46)
- **F084** — [Doctor checks for agent devices](./backlog/F084-doctor-device-checks.md) — `Todo`
- **F085** — [Set up a new device with one command from AI Maestro](./backlog/F085-install-device-bridge-from-maestro.md) — `Todo`
- **F086** — [Open the device protocol: name, public repo, website and docs](./backlog/F086-device-protocol-public-site-docs.md) — `Done` (public; agentdevices.org)
- **F087** — [See the conversation of any agent, with or without tmux](./backlog/F087-conversation-view-without-tmux.md) — `Todo` (spec written)
- **F088** — [Wake agents that live outside AI Maestro when a message arrives](./backlog/F088-amp-gateway-wakes-outside-agents.md) — `Todo` (idea to shape)
- **F089** — [One pattern for the mesh: a directory on every host](./backlog/F089-mesh-directory-one-pattern.md) — `In Progress` (steps 1-2 and part of 3 in 0.107.40-0.107.42; next: names in every view, public keys, then teams, projects and orgs)
- **F090** — [Version history for an agent's documents, canvases and settings, with Git](./backlog/F090-version-history-for-documents-and-settings.md) — `Todo`
- **F091** — [The Town: default town at install, join from the new machine, and merge](./backlog/F091-town-first-run-join-merge.md) — `Todo` (spec written)
- **F092** — [One voice per agent, on every device and call](./backlog/F092-one-voice-per-agent.md) — `In Progress` (voice on devices and calls 0.106.80-0.106.274; left: voice notes in messages, streaming calls)
- **F093** — [Search in the chat](./backlog/F093-chat-search.md) — `Done` (0.106.83)
- **F094** — [Days and times in the chat](./backlog/F094-chat-days-and-times.md) — `Done` (0.106.83)
- **F095** — [Talk to an agent without tapping: it listens all the time](./backlog/F095-always-listening.md) — `In Progress` (wake phrase on the board (ADP F009); left: kiosk listening, grant, guest and mute rules)
- **F096** — [Companion mode in the phone app](./backlog/F096-companion-mode-in-the-app.md) — `Done` here (server 0.106.96-0.106.99; the App Store release is ai-maestro-app's)
- **F097** — [Speech and hearing on another machine](./backlog/F097-voice-on-another-host.md) — `Todo`
- **F098** — [Device conversations show in the agent's chat](./backlog/F098-device-conversations-in-the-chat.md) — `Done` (0.106.101)
- **F099** — [Hear a device's speech with ElevenLabs Scribe](./backlog/F099-elevenlabs-scribe-hearing.md) — `Done`
- **F100** — [Experiment: the cerebellum, an agent's fast voice at its devices](./backlog/F100-speech-agent-experiment.md) — `Moved` (the cerebellum is in the private jarvisbot module since 0.106.291)
- **F101** — [Kiosk auth: the owner proves it is them with a tap and a picture](./backlog/F101-kiosk-auth-by-face.md) — `Todo` (later)
- **F102** — [Jev decides if a turn is light (the cerebellum answers) or heavy (the main session works)](./backlog/F102-jev-routes-cerebellum-turns.md) — `Moved` (with the cerebellum to the private jarvisbot module)
- **F103** — [A paired device can speak as its owner (the phone counts as Juan)](./backlog/F103-paired-device-speaks-as-person.md) — `Done`
- **F107** — [One sync channel between hosts](./backlog/F107-one-sync-channel-between-hosts.md) — `Done` (steps 1–4, v0.106.131)
- **F109** — [Each host says what it can run](./backlog/F109-host-capabilities.md) — `In Progress` (probe and Settings row in 0.106.156, enforced for meetings and video calls, calls say when the speaking side cannot run 0.107.47; open: indexing check (needs a decision for small hosts), a public reachability probe)
- **F111** — [Chat beside every terminal](./backlog/F111-chat-beside-every-terminal.md) — `Done` (0.106.178)
- **F114** — [Research: A2UI surfaces in Agent Actions and canvas documents](./backlog/F114-a2ui-research.md) — `In Progress` (prototype 0.106.193, agent-actions skill 1.4.0 in 0.106.199, icons and Markdown 0.106.205; left: the step 5 decision on A2UI in AAP, the evals measurement)
- **F115** — [Lola in the car: agent calls through CarPlay](./backlog/F115-lola-in-the-car.md) — `In Progress` (CallKit and CarPlay in the phone app; left: the driving state)
- **F117** — [Poppy: pages for agent access to companies](./backlog/F117-poppy-agent-access-pages.md) — `Blocked`
- **F118** — [Governance actions and approvals through the policy engine](./backlog/F118-governance-actions-and-approvals.md) — `In Progress` (steps 1-2 in 0.106.229-0.106.230; step 3 actions, signed approvals and fail-closed 0.106.235-0.106.241; the rest waits for a real need; step 4, the org layer, not started)
- **F128** — [Switch to a fallback credential when a session hits its usage limit](./backlog/F128-fallback-credential-on-usage-limit.md) — `Done` (0.106.241)

### Mobile toy (Bruce)

An agent's body in a toy that travels with its person: no screen, no button, any network. Protocol and firmware items for the same work are in the ADP repository's backlog (B002, F010, F011, F012).

- **F129** — [An agent's Wi-Fi networks, set up on its devices by AI Maestro (settings and the phone app)](./backlog/F129-agent-networks-for-devices.md) — `In Progress` (server 0.106.266, Bluetooth setup in app 1.0.7; left: the app saves new networks back)
- **F130** — [The device endpoint on the internet through a Cloudflare tunnel](./backlog/F130-device-endpoint-on-the-internet.md) — `In Progress` (tunnel listener AIMAESTRO_DEVICE_RELAY_PORT in 0.106.266; left: the Settings part (env vars only today), the phone-hotspot field test)
- **F131** — [Device speech that is loud and clean on small speakers](./backlog/F131-device-speech-loud-and-clean.md) — `Done` (0.106.265, 0.106.267)

### Security

- **F132** — [An agent acts only as itself (GHSA-mmf3-jr8g-c546)](./backlog/F132-agents-act-only-as-themselves.md) — `Done` (0.106.284; advisory published 2026-11-29)
- **F133** — [Agent definitions: list them, add one from a repo URL](./backlog/F133-agent-definitions-catalog.md) — `Done` (0.107.0-0.107.3: types from a manifest, add from a repo URL, update and remove, skills)
- **F134** — [AI Maestro Modules: one contract for features that plug in](./backlog/F134-ai-maestro-modules.md) — `Done` (0.107.50: loader, host API v1, our three modules, Settings, CLI, public example)
- **F135** — [Build once, ship the build to every host](./backlog/F135-build-once-ship-the-build.md) — `Proposed` (deploys take 5–10 min per host, 3 of them building)
- **F136** — [Agent status from OSC 7501 (the Program Status Protocol)](./backlog/F136-agent-status-from-osc-7501.md) — `In Progress` (Codex reports under tmux since 0.107.63; Claude Code needs tmux 3.9)
- **F137** — [A rename moves the agent's AMP address (spec first)](./backlog/F137-rename-moves-amp-address.md) — `Todo` (design first; Juan reviews; replaces the reverted #946/#947)
- **F138** — [Work an agent started in the background counts as Working](./backlog/F138-background-work-counts-as-working.md) — `Done` (subagents and background processes keep the agent Working after its turn ends)
- **F139** — [agentic-verify: a skill for an independent checker](./backlog/F139-builder-and-checker-team.md) — `In Progress` (skill, not core; own repo, private until the blog post)
- **F140** — [Memory keeps what was tried and rejected, with the reason](./backlog/F140-memory-keeps-tried-and-rejected.md) — `Todo`
- **F141** — [Task cards with stages, and partial progress in the fleet view](./backlog/F141-task-stages-and-partial-progress.md) — `Todo` (relates F138, F076)
- **F142** — [An agent map: what an agent is made of, in one view](./backlog/F142-agent-map-view.md) — `Todo`
- **F143** — [The default working folder for new agents is a setting](./backlog/F143-default-working-folder-setting.md) — `Todo` (was the unfiled configuration line)
- **F144** — [Canvas pages: full screen, download, and editing](./backlog/F144-canvas-full-screen-download-edit.md) — `In progress` (spec: docs/SPEC-CANVAS.md) (edit in three levels, asking the agent first)
- **F145** — [Where canvas pages live: in the agent's data, optionally published to its repository](./backlog/F145-canvas-pages-live-with-the-agent.md) — `Done` (spec: docs/SPEC-CANVAS.md) (today not in the repo; check they survive a move)
- **F146** — [Canvas apps: pages that link to each other, with the agent behind them](./backlog/F146-canvas-apps-linked-pages.md) — `Todo` (spec: docs/SPEC-CANVAS.md) (AAP proposal first)
- **F147** — [Antigravity CLI (`agy`) as a first-class agent program](./backlog/F147-antigravity-cli-support.md) — `Todo` (Gemini CLI no longer serves personal accounts; needs a Google login to test)
- **F148** — [Task stages that stop for a person at set points](./backlog/F148-stages-with-approval-points.md) — `Todo` (first of the three; builds on F141 and F118)
- **F149** — [Scores for finished work, by a second agent](./backlog/F149-score-finished-work.md) — `Todo` (after F139 is in use)
- **F150** — [A whole team from one repository](./backlog/F150-team-from-a-repository.md) — `Todo` (last of the three; extends F133)
- **F151** — [A trustworthy idle signal for remote agents](./backlog/F151-idle-signal-for-remote-agents.md) — `Completed`
- **F152** — [The interface in several languages, Spanish first](./backlog/F152-languages-spanish-first.md) — `In Progress`
- **F153** — [Events for a platform that runs AI Maestro](./backlog/F153-webhook-events-for-platforms.md) — `Done` (PR #1073)
- **F154** — [Rotate a remote agent's tokens](./backlog/F154-rotate-remote-agent-tokens.md) — `Done`
- **F155** — [A "no terminal here" mode for the page](./backlog/F155-no-terminal-mode.md) — `Todo`
- **F156** — [A terminal attach that does not resize the agent's screen](./backlog/F156-terminal-attach-without-resize.md) — `Done`
- **F157** — [An agent's program starts again; the pane is never left at a shell](./backlog/F157-agent-program-restarts.md) — `Done`
- **F158** — [Remote agents follow the load balancer model: registered, healthy, draining](./backlog/F158-remote-agent-target-states.md) — `Done`
- **F159** — [A remote wake starts the program with the agent's settings and identity](./backlog/F159-remote-wake-launch-settings.md) — `In Progress`
- **F160** — [The chat of a remote agent reads its machine](./backlog/F160-remote-agent-chat.md) — `Todo`
- **F161** — [A remote agent can be created with its own id (a restore keeps it)](./backlog/F161-remote-agent-given-id.md) — `In Progress`
- **F163** — [Wake a suspended remote agent when a message arrives](./backlog/F163-remote-agent-wake-hook.md) — `Done`
- **F167** — [The host checks signatures on a remote agent's inbox itself](./backlog/F167-host-verifies-remote-inbox-signatures.md) — `Pending`
- **F168** — [Transfer carries the agent's estate (estate.yaml)](./backlog/F168-transfer-carries-estate.md) — `Done`
- **F169** — [The host pulls external AMP mail for its agents](./backlog/F169-host-pulls-external-amp-mail.md) — `Approved`
- **F170** — [Connect email from one page (Settings → Email)](./backlog/F170-email-settings-page.md) — `Proposed`

## Bugs

- **B001** — [Two browsers on one agent fight over the terminal size](./backlog/B001-multi-client-terminal-sizing.md) — `Done`
- **B002** — [wterm and ws are behind](./backlog/B002-wterm-and-ws-updates.md) — `Done`
- **B003** — [Clicking a question option may not confirm it](./backlog/B003-option-click-missing-enter.md) — `Done` (does not reproduce on Claude Code 2.1.318; no code change)
- **B004** — [Audit remaining shell-string external commands (git, aws) for injection](./backlog/B004-shell-string-external-command-audit.md) — `Done` (0.106.69)
- **B005** — [Listener network posture (bind address / firewall)](./backlog/B005-listener-network-posture.md) — `Wontfix` (no auth is by design)
- **B006** — [AMP signature refusals (403) leave no readable record](./backlog/B006-amp-refusals-not-recorded.md) — `Done` (0.106.69)
- **B007** — [Leftovers from the skills and prompts audit](./backlog/B007-prompt-audit-leftovers.md) — `Done` (factory deploy needs GitHub billing, see item)
- **B008** — [GET /api/agents/:id/tracking returns 500 for every agent](./backlog/B008-tracking-endpoint-500.md) — `Done`
- **B009** — [A request for an unknown agent id creates an agent and a database folder](./backlog/B009-unknown-agent-id-creates-agent.md) — `Done` (0.60.4)
- **B010** — [Shell injection and unchecked ids that become file paths](./backlog/B010-injection-and-unchecked-path-ids.md) — `Done` (0.62.0)
- **B011** — [Agent status that is set and never cleared (wakes deferred or dropped)](./backlog/B011-status-set-and-never-cleared.md) — `Done` (0.62.0)
- **B012** — [Headless routes behave differently from the Next.js routes](./backlog/B012-headless-routes-differ-from-next-routes.md) — `Done` (0.62.0)
- **B013** — [Logs that grow without a limit (hook debug log 373 MB, pm2 log 3.4 GB); cap at 50 MB](./backlog/B013-unbounded-logs-need-rotation.md) — `Done` (0.60.5)
- **B014** — [Logs and files that grow without limit across the AI Maestro ecosystem (epic, ranked, one fix per repo)](./backlog/B014-ecosystem-log-and-disk-hygiene.md) — `In Progress` (0.61.0; retention after consolidation since 0.107.39, but consolidation is paused on most hosts; next: purge `api-request-blob` rows per host with server stopped, measured 20 GB to 332 MB; email-bridge, slack-watcher and cloudflare-tunnel audit open)
- **B015** — [Clearing a staged notice with backspaces also deletes what a person was typing](./backlog/B015-staged-text-clear-deletes-human-typing.md) — `Done` (0.106.3)
- **B016** — [AMP: a sender on the local provider domain is trusted without a signature check](./backlog/B016-amp-local-domain-sender-unverified.md) — `Done`
- **B017** — [Gateways: /api is open when ADMIN_TOKEN is unset](./backlog/B017-gateway-open-api-without-token.md) — `Done` (aimaestro-gateways#14)
- **B018** — [Installers for agent-identity and agent-files run from main with no checksum](./backlog/B018-installers-unpinned-curl-bash.md) — `Done` (agent-identity v0.4.2, agent-files v0.1.1)
- **B019** — [The call screen says "connected" after 2.5 seconds, whatever happens](./backlog/B019-call-overlay-fakes-connection.md) — `Done` (0.106.18)
- **B020** — [AI Maestro's own secrets are kept in plain files, outside the vault](./backlog/B020-service-secrets-outside-the-vault.md) — `Done` (0.107.37; steps 3 and 5 with F059)
- **B021** — [Agents on one host can read every secret and every agent key on it](./backlog/B021-agents-on-a-host-share-one-key-store.md) — `Done` (docs)
- **B022** — [Hook state files are keyed by folder, not by agent or session](./backlog/B022-chat-state-files-keyed-by-folder.md) — `Done`
- **B023** — [Orphan tmux sessions are registered in folders other agents own](./backlog/B023-orphan-sessions-bypass-folder-rule.md) — `Done` (0.106.62)
- **B024** — [System text (skills, Stop hook feedback, message notices) shows in the chat as the person's message](./backlog/B024-skill-text-shows-as-chat-message.md) — `Done` (0.106.68, #767)
- **B025** — [The approval card shows the command, then only the options](./backlog/B025-approval-card-loses-command.md) — `Done` (0.106.67, #768)
- **B026** — [Pasted text shows twice in the chat, once with raw `<pasted_content>` tags](./backlog/B026-pasted-text-shows-raw-wrapper-twice.md) — `Done` (0.106.66, #769)
- **B027** — [A message sent while the agent works shows as Queued and as delivered at once](./backlog/B027-queued-message-shows-queued-and-delivered.md) — `Done` (0.106.68, #770)
- **B028** — [The dashboard forgets which agent was open and opens another one](./backlog/B028-dashboard-forgets-open-agent.md) — `Done` (0.106.67, #773)
- **B029** — [The meeting chat's poll has no timeout and hides every error](./backlog/B029-meeting-poll-no-timeout.md) — `Done` (0.106.69, #782)
- **B030** — [A schedule run reports "success" without proof the prompt reached the agent](./backlog/B030-schedule-run-success-without-delivery.md) — `Done` (0.106.69)
- **B031** — [The compaction summary shows in the chat as the person's message](./backlog/B031-compact-summary-shows-as-message.md) — `Done` (0.106.69, #786)
- **B032** — [Agents with no tmux session: /term retries forever, and hibernated agents read as outside](./backlog/B032-no-tmux-session-close-code-and-last-runtime.md) — `Done` (0.106.71, #792)
- **B033** — [A person's message shows a unique id, not their name](./backlog/B033-person-message-shows-id-not-name.md) — `Done` (0.107.42)
- **B034** — [A message to anyone on a sleeping host is refused, not kept](./backlog/B034-message-refused-when-host-down.md) — `Done` (0.107.43)
- **B035** — [Agent directory sync is never started](./backlog/B035-agent-directory-sync-never-started.md) — `Done` (v0.106.125, reads /mesh)
- **B036** — [Hearing on the host guesses the language, and can write English as Russian](./backlog/B036-hearing-guesses-the-wrong-language.md) — `Done`
- **B037** — [Words from a device reached the agent 15 seconds after they were ready (to check)](./backlog/B037-device-words-reached-agent-late.md) — `Completed`
- **B038** — [Chat shows nothing while the agent works (web and app)](./backlog/B038-chat-shows-no-working-state.md) — `Done`
- **B039** — [Wake started a new agent on the default model, not the record's (to check)](./backlog/B039-wake-model-not-applied.md) — `Done`
- **B040** — [A new agent wakes blank: no first prompt, no identity](./backlog/B040-wake-sends-no-first-prompt.md) — `Done`
- **B042** — [The registry and the trust flag are written in place; an unreadable registry reads as empty](./backlog/B042-registry-and-claude-json-writes-not-atomic.md) — `Done` (0.106.226)
- **B043** — [SECURITY.md contradicts the design and itself](./backlog/B043-security-md-contradicts-the-design.md) — `Done`
- **B044** — [Any web page in the operator's browser can reach the server (no Origin check)](./backlog/B044-cross-origin-requests-reach-the-server.md) — `Done`
- **B045** — [The agent record still carries legacy fields and migrates on every read](./backlog/B045-agent-record-legacy-fields.md) — `Done` (registry schema 1: one-time migration, model on agent.model, AgentView)
- **B046** — [A deleted agent's device key stays in its backup, and export leaves devices behind](./backlog/B046-device-key-in-agent-backup.md) — `Completed`
- **B047** — [The agents CLI is refused on a host that has an access token](./backlog/B047-agent-cli-refused-with-access-token.md) — `Done` (calls itself by Tailscale address; workaround AIMAESTRO_API_BASE=localhost)
- **B048** — [Creating an agent on another host makes its folder on this computer](./backlog/B048-agent-cli-remote-create-uses-local-paths.md) — `Done` (the target host makes the folder; plugin 1.19.51)
- **B049** — [Attachments on a message to another host point at localhost](./backlog/B049-cross-host-attachments-point-at-localhost.md) — `Done` (the link names the sending host's mesh URL)
- **B050** — [Canvas pages are lost when an agent is exported or moved](./backlog/B050-canvas-pages-lost-on-move.md) — `Done` (docs/SPEC-CANVAS.md, phase 1)
- **B051** — [A click on a canvas page can answer a permission question](./backlog/B051-canvas-click-answers-permission.md) — `Done` (docs/SPEC-CANVAS.md, phase 1)
- **B052** — [A canvas page's raw address runs in the dashboard's origin](./backlog/B052-canvas-raw-address-not-sandboxed.md) — `Done` (docs/SPEC-CANVAS.md, phase 1)
- **B053** — [Automated text typed into an agent's terminal answers its question](./backlog/B053-multiple-choice-question-answered-by-typing.md) — `Completed` (found with B051)
- **B054** — [The access gate refuses the check-in of a remote agent](./backlog/B054-remote-agent-checkin-refused.md) — `Done`
- **B055** — [A message notice is typed into the line a person is writing](./backlog/B055-notice-typed-into-a-persons-line.md) — `Completed` (docs/DESIGN-TYPING-GUARD.md)
- **B056** — [A background task holds an agent's messages back](./backlog/B056-background-task-holds-messages.md) — `Completed`
- **B057** — [A long message loses its start](./backlog/B057-long-message-loses-its-start.md) — `Completed`
- **B058** — [A remote agent's terminal does not know its size](./backlog/B058-remote-agent-terminal-size.md) — `Completed`
- **B059** — [A remote agent's status never reaches AI Maestro](./backlog/B059-remote-agent-status.md) — `Completed`
- **B060** — [A remote agent shows offline for a minute after a wake](./backlog/B060-first-heartbeat-retry.md) — `Completed`
- **B061** — [A message can reach the wrong agent: name and address rules](./backlog/B061-agent-address-rules.md) — `Completed` (v0.107.98, docs/design/agent-address-rules.md)
- **B062** — [The agent server has no limit on wrong tokens](./backlog/B062-agent-server-wrong-token-limit.md) — `Completed`
- **B063** — [Stale mesh directory entries refuse a unique name](./backlog/B063-mesh-directory-stale-entries.md) — `Done: rules 1–6 built` (docs/design/mesh-directory-stale-entries.md)

## Unfiled

None. Reviewed 2026-12-09: the configuration line became F143; "Host Sync Phase 3: Retry queue" is superseded by F107 (one sync channel with reconnect and resync) and store-and-forward for sleeping hosts (F089 step 2, B034).
