# Phase 03: Export Transcripts

This phase implements comprehensive transcript export functionality that allows users to export agent conversations in multiple formats (JSON, Markdown, TXT, CSV) with various customization options. We'll build an async job system for handling large exports, provide real-time progress tracking, and support exporting individual messages, full sessions, or entire agent histories.

## Tasks

- [ ] Implement transcript data extraction and processing:
  - Enhance `lib/transcript-export.ts` with core export functions:
    - extractTranscript(agentId, sessionId, options) - Fetch messages from CozoDB
    - extractMessagesByDateRange(agentId, startDate, endDate, options) - Date-range based extraction
    - extractAllAgentMessages(agentId, options) - Full agent history extraction
    - filterMessages(messages, filters) - Apply inclusion/exclusion filters
  - Implement message enrichment:
    - enrichMessagesWithMetadata(messages, agentData) - Add agent/session metadata
    - addTimestampFormatting(messages, format) - Format timestamps (ISO, relative, custom)
    - addMessageGrouping(messages, groupBy) - Group messages (by conversation, by hour, by day)

- [ ] Build format-specific exporters:
  - JSON exporter in `lib/transcript-export.ts`:
    - formatAsJSON(transcript, options) with pretty-print and compact modes
    - Include metadata section (agent info, session info, export timestamp)
    - Support JSON schema versioning for future compatibility
    - Add message structure validation before export
  - Markdown exporter in `lib/transcript-export.ts`:
    - formatAsMarkdown(transcript, options) with configurable header levels
    - Support message type styling (bold for user, italic for assistant, code blocks for system)
    - Add table of contents generation for long transcripts
    - Include code syntax highlighting for code messages
  - Plain text exporter in `lib/transcript-export.ts`:
    - formatAsPlainText(transcript, options) with customizable delimiters
    - Support line wrapping and width settings
    - Add separator lines between message groups
    - Include minimal metadata footer
  - CSV exporter in `lib/transcript-export.ts`:
    - formatAsCSV(transcript, options) with configurable columns
    - Support column ordering and custom headers
    - Handle message content escaping (quotes, newlines)
    - Include summary statistics row at end

- [ ] Create async job system for large exports:
  - Implement export job queue in `lib/export-queue.ts`:
    - ExportJob class with state (pending, processing, completed, failed)
    - JobQueue class for managing concurrent exports (max 3 concurrent jobs)
    - Job persistence in CozoDB for resilience
    - Job cleanup mechanism (remove completed jobs after 24 hours)
  - Add job progress tracking:
    - ProgressTracker class with stages (extraction, formatting, writing)
    - Percentage calculation based on message count
    - Estimated time remaining calculation
    - Job log capture for debugging

- [ ] Build export API routes with job management:
  - Enhance `app/api/agents/[id]/export/route.ts`:
    - POST endpoint with body: { format, options, dateRange, sessionId }
    - Return jobId immediately and process export in background
    - Support synchronous export for small transcripts (< 100 messages)
    - Validate export options and provide helpful error messages
  - Implement `app/api/export/jobs/[jobId]/route.ts`:
    - GET endpoint for job status and progress
    - Include download URL when job completes
    - Provide job log for failed exports
    - Support job cancellation (DELETE endpoint)
  - Add export listing endpoint:
    - Create `app/api/export/jobs/route.ts`
    - List recent export jobs with status and metadata
    - Filter by agent, status, date range
    - Support pagination for large job lists

- [ ] Implement file storage and download system:
  - Create export file storage in `lib/export-storage.ts`:
    - ExportStorage class for managing export files
    - Store exports in `~/.aimaestro/exports/` directory
    - Implement file naming convention (agent-timestamp-format.ext)
    - Add automatic cleanup of old exports (> 7 days)
  - Add file compression:
    - Compress large exports (> 10MB) as gzip
    - Store compression metadata in export job
    - Handle decompression on download

- [ ] Build export UI components:
  - Create `components/TranscriptExport.tsx`:
    - Export form with format selector (radio buttons with descriptions)
    - Date range picker with presets (today, last week, custom, all time)
    - Session selector dropdown (all sessions, specific session)
    - Export options panel (format-specific options toggleable)
    - Export button with loading state
  - Create `components/ExportJobsList.tsx`:
    - List of export jobs with status indicators (pending, processing, completed, failed)
    - Progress bars for active jobs with percentage
    - Download buttons for completed jobs
    - Retry button for failed jobs
    - Delete button for completed jobs
  - Create `components/ExportOptions.tsx`:
    - JSON options: pretty print, include metadata, schema version
    - Markdown options: header level, code highlighting, TOC
    - Plain text options: delimiter, width, line wrapping
    - CSV options: columns, include metadata, summary row

- [ ] Integrate export into agent detail views:
  - Update `app/page.tsx`:
    - Add "Export" button to agent header action menu
    - Integrate export modal (triggered by button click)
    - Show export job status in agent detail view
    - Add notification when export completes
  - Update `components/TerminalView.tsx`:
    - Add export current session action
    - Quick export from context menu (right-click in terminal)
  - Update `components/SessionList.tsx`:
    - Add export session action to session context menu
    - Show export status indicator for session exports

- [ ] Add export UX enhancements:
  - Implement export preview:
    - Show first 10 messages of export before confirming
    - Display export file size estimate
    - Show number of messages to be exported
  - Add keyboard shortcuts:
    - Ctrl+E / Cmd+E - Open export dialog for current agent
  - Add export templates:
    - Save common export configurations as templates
    - Load template from export dialog
    - Manage templates (create, rename, delete)

- [ ] Test export functionality thoroughly:
  - Test small export (10-50 messages):
    - Test all formats (JSON, MD, TXT, CSV)
    - Validate output structure and content
    - Test synchronous export flow
  - Test large export (1000+ messages):
    - Verify async job creation
    - Test progress updates at 25%, 50%, 75%, 100%
    - Verify file download link appears
    - Test job cancellation during processing
  - Test export options:
    - Test date range filtering
    - Test session-specific export
    - Test format-specific options
    - Test export templates save/load
  - Test error conditions:
    - Invalid agent ID
    - No messages in date range
    - File write permission errors
    - Job queue full (max 3 concurrent)
  - Validate export file contents:
    - JSON: valid JSON, includes all metadata
    - MD: proper formatting, code blocks, headers
    - TXT: correct delimiters, line wrapping
    - CSV: valid CSV, proper escaping

- [ ] Performance and scalability:
  - Benchmark export performance:
    - 100 messages: < 500ms (synchronous)
    - 1000 messages: < 5s (async job)
    - 10000 messages: < 30s (async job)
  - Optimize for memory usage:
    - Stream large exports instead of loading all messages
    - Use generator functions for message iteration
    - Clear message buffers after formatting
  - Test concurrent exports:
    - Verify job queue limits (max 3 concurrent)
    - Test 4th export waits until job completes
    - Verify no race conditions in file writing

- [ ] Documentation and polish:
  - Add export documentation modal:
    - Explain export formats and use cases
    - Provide export examples
    - Document export options per format
  - Add export FAQ:
    - How long does export take?
    - Where are exports stored?
    - Can I automate exports?
  - Ensure export UI follows design system:
    - Consistent with agent management UI
    - Proper loading states and error display
    - Accessible keyboard navigation
  - Run `yarn lint` and `yarn build` to verify no regressions

---

## Transfer package (format 1.3.0)

AI Maestro's own format for moving or copying an agent between hosts. It is not an AMP wire format: AMP only sees
the same agent, with the same key and address, on a new host.

### Contents of the ZIP

| Entry | What it is |
|---|---|
| `manifest.json` | Version `1.3.0`, source host, and `contents` (`amp`, `hasSchedule`, `transcriptsFrom`, `workingFolder`, ...) |
| `registry.json` | The registry entry |
| `agent.db` | The memory database |
| `schedule.json` | The agent's scheduled tasks |
| `host-schedules.json` | Its entries in the host-wide `~/.aimaestro/schedules.json` (`/api/agents/{id}/schedules`). Added on import for the same agent id only; a copy under a new id does not get them |
| `amp/config.json`, `amp/IDENTITY.md`, `amp/keys/public.pem` | The AMP identity in clear (address, tenant, public key) |
| `amp/messages/inbox/`, `amp/messages/sent/`, `amp/attachments/` | The AMP mailbox |
| `amp/sealed.json` | **Move only.** The private key, external provider registrations and the device key, sealed to the target |
| `transcripts/` | `~/.claude/projects/<encoded working folder>/`, Claude Code's conversations |
| `workdir.tar` | The working folder's files, including `.git`, without `node_modules` and `.next` (packed with `COPYFILE_DISABLE=1`: no macOS `._*` files). Transfer always, Export with `?workingFolder=true`. At most 2 GB, else the export is refused |
| `agent-folder/` | Every other file of `~/.aimaestro/agents/<id>/`: its task board (`tasks.json`), `speaking/`, `memory-recalls.*`, `brain/` and any file added later. A deny-list (`agentFolderFiles`), so a new file type travels by default. Left out (names compared in any letter case): what has its own entry here, `keys/`, `registrations/`, `gh-config/`, `claude-home.json`, `agent-token`, the cloud agents' login files, names that look like a secret (`credential`, `secret`, `token`, `auth`, `private`, `api_key`, `password`, `cookie`, `id_rsa`, `id_ed25519`, `.env`, `.netrc`, `.pem`, `.key`, `.p12`, `.pfx`; the import lists these in a warning), `status.json`, `agent.db-*`, locks and symlinks. Under a new id, the agent's id in its task board files and `commits.json` becomes the new one |
| `messages/`, `skills/`, `hooks/`, `canvas/`, `avatar/`, `devices/` | As before (`devices/` only when asked; in a move without `identity.json`, which is in the sealed box) |

Left out on purpose: `amp/keys/private.pem` in clear (never), and registrations with a `.local` provider (they
name the old host's URL and an API key only that host accepts; `amp-send` registers again on the first send).
`.git` is kept whole even when the repo has a remote: stashes, unpushed branches and the index live only there.

**Only `amp/sealed.json` is encrypted.** Everything else, including the working folder (its `.env` files too), the
memory database and the conversations, crosses the network as it is. Transfer between hosts only over an encrypted
link such as Tailscale.

### Where a transfer goes

`POST /api/agents/{id}/transfer` takes `targetHostId`, a peer in `hosts.json`, and sends to that host's URL. A URL
in the request is ignored, and this host itself is refused: the package holds the private key, the working folder
and the conversations, and a move then removes the agent here.

A **clone** carries no private key: it is another agent, imported with `newId` and `skipKeys`, so it gets a new id
and makes its own identity when it wakes. Agent names are unique across hosts, so a clone needs `newAlias`.

### Sending the package

The source sends the ZIP as the body of `POST /api/agents/import`, `Content-Type: application/zip`, with the import
options as JSON in the `X-Import-Options` header. The target streams it to a private temp file, so a large
`agent.db` never sits in memory. It stops with 413 past `AIMAESTRO_IMPORT_MAX_BYTES` (default 50 GB), and answers 507
before reading when the temp folder has less free space than twice the `Content-Length` plus 512 MB (the zip and its
unpacked copy). Options that are not a JSON object answer 400. The older multipart form still works up to 400 MB
(both routes read it into memory).

### Sealing

1. The target answers `POST /api/agents/import/seal-key` with `{ keyId, publicKey, expiresAt }`: an X25519 key
   (SPKI DER, base64) that it keeps in memory for 5 minutes and uses once.
2. The source makes its own X25519 key, derives `HKDF-SHA256(ECDH, salt, "aimaestro-transfer-seal-1|<keyId>")`, and
   encrypts `{"files": {"keys/private.pem": <base64>, "registrations/<provider>.json": <base64>}}` with AES-256-GCM,
   additional data `<keyId>|<agent id>`. `amp/sealed.json` is
   `{ format: "aimaestro-transfer-seal-1", keyId, ephemeralPublicKey, salt, iv, tag, ciphertext }`.
3. `POST /api/agents/import` takes the package; the key id is in `amp/sealed.json`. The target deletes the one-time
   key whether the box opens or not.

### Import checks (before anything is written)

- A package with `amp/keys/public.pem` needs a private key: from `amp/sealed.json`, or `keys/private.pem` in a
  package older than 1.3.0. Missing or empty: `key_missing`. Its derived public key differs from the package's:
  `key_mismatch`. Unknown, used or expired seal key: `seal_key_unknown`. A box that does not open: `seal_open_failed`.
  `skipKeys` imports without the identity (the agent makes a new one when it wakes).
- A private key in clear (`keys/private.pem` in a package older than 1.3.0) is refused by default:
  `unsealed_key_refused`. Anyone who had the file can sign as the agent. The person allows it for one import only
  with `allowUnsealedKey: true` (exactly `true`; the Import dialog offers a checkbox with a warning after this
  refusal). Every allowed use is logged on the server (`[Import] Unsealed private key accepted`, with the agent id
  and the key fingerprint, never key material) and noted in the import's warnings.
- The device key (`devices/identity.json`) is the other raw key a package can carry. In a move it travels inside
  `amp/sealed.json`. In clear (a plain export with `?devices=true`, or a move from an older host) it is taken only
  from a package whose sealed box opened with this host's one-time key, or with `allowUnsealedKey: true`; otherwise
  `unsealed_key_refused`. `skipKeys` and `newId` leave the devices behind.
- An import never replaces a key this host knows for the agent: `key_conflict`, 409, nothing written, sealed or
  unsealed. Checked when the key would be installed (the package keeps its id: no other agent here has it, or it is
  the agent an overwrite replaces), comparing hex keys without regard to case: the registry entry of that agent and
  of the one an overwrite replaces, their AMP folders (`~/.agent-messaging/agents/<id>/keys/public.pem`), their
  provider records (`~/.aimaestro/agents/<id>/keys/public.pem`), and the key ledger
  (`~/.aimaestro/amp/known-keys.json`) for the agent's new and old address. The message names the source and the
  ways out (`skipKeys`, `newId`, or rotate the key first).
  A package whose id another agent here has imports, as before, as a copy with a new id and no key. A key on the
  revocation list (`~/.aimaestro/amp/revoked-keys.json`) is refused: `key_revoked`, 409. The mesh directory carries
  no public keys yet, so it is not checked.
- `POST /api/agents/import/seal-key` is unauthenticated, like the rest of the API (the network is the trust
  boundary), so anyone on the network can get a one-time key and send a sealed package. The unsealed-key gate
  prevents accidents; `key_conflict` and the revocation check are what stop a package from replacing a key.
- The seal-key answer lists `features`. A move of an agent with devices needs `sealed-devices` there: an older
  target ignores the device key in the box, so the source fails before the export ("Update it first") instead of
  leaving the agent on both hosts.
- If another key appears in the AMP folder while the import runs (it is read again just before it is written), the
  rest of the agent is already imported: its key and devices are left out with a warning, no proof goes back, and a
  move keeps the agent on its source host.
- The organization in `amp/config.json` must be this host's (`organization_mismatch`, 409), unless
  `renameOrganization`, which moves the address to this host's organization.
- The AMP folder is written to `~/.agent-messaging/agents/<id>/` with 0700 folders and 0600 files. With the private
  key there, the wake does not run `amp-init`.
- The working folder must be under this user's home and not inside a dot-folder (`~/.ssh`, `~/.config` ...), else the
  import is refused (`working_folder_refused`). It is unpacked only into a missing or empty folder, before any clone,
  with `--no-same-owner --no-same-permissions`. A symlink whose target is absolute, has a `..` segment, does not
  resolve, or resolves outside the folder makes the unpack roll back: everything unpacked is removed (a warning says
  so).
- Registrations are installed only from the sealed box; a clear `amp/registrations/` or top-level `registrations/`
  in the package is dropped.
- `metadata.amp`, `ampIdentity` and `ampRegistered` in the package's `registry.json` are never imported. With the
  key installed, the target writes them itself; a copy or an import without keys has none.
- With overwrite, an agent here that has the package's id but another name is not replaced: the import gets a new id.
- With the key installed, the registry entry's `metadata.amp` records it as registered (`registeredVia: "transfer"`,
  the address and fingerprint). A registration of the name from outside the agent's session then gets
  `proof_required` and succeeds with a proof signed by the key, as for any registered agent; another key stays
  `name_taken`. Not `amp-v1-api`: that marks an external agent, which pulls its messages from the relay.
- After installing the key, the target signs `aimaestro-transfer-proof-1|<keyId>|<agent id>` with it (Ed25519) and
  returns the signature as `identityProof`. Transcripts go to the folder
  that the new working directory encodes to; a conversation already there is kept.

### Move order

A move of an agent with a running tmux session is refused (409, "Hibernate it first"): the package is a snapshot,
and a session still running would keep working here.

The source removes the agent and its messages only after `identityProof` verifies against the agent's public key
(and `stats.devicesImported` is true when it has devices). `keysImported: true` alone is not trusted. Otherwise the
agent stays on both hosts, with a warning. Even then the AMP folder is not deleted: it moves to
`~/.agent-messaging/agents/.transferred/<id>-<time>/` (0700), so the key is never lost. The working folder and the
transcripts on the source are never deleted. The source removes, in this order and each step on its own: the
registry entry, the in-memory Agent (subconscious and database), its host-wide schedules, its devices, its folder and
messages, then the AMP folder (moved aside). A step that fails is named in the warning; the others still run.
The agent folder is not deleted either: it moves to `~/.aimaestro/agents/.transferred/<id>-<time>/` (0700), so a
file the package did not carry is never lost (older versions deleted it, and the task board, `speaking/` and
`memory-recalls` with it).

Both `.transferred/` folders hold private keys (0700). Remove a folder in it once the agent works on its new host (it sends and
peers accept it) and you will not move it back.

### Moving many agents

`scripts/batch-move-agents.mjs` moves a list of agents from this host, one at a time, through the same
`POST /api/agents/{id}/transfer` (move mode) on the local server. It has no transfer code of its own, so every check
above still applies to each agent. Run it on the host the agents are on.

The plan is a text file, one agent per line: the agent's name or id, then the target host's id in `hosts.json`.

```
# agent        target host
backend-api    host-b
docs-writer    host-b
researcher     host-c
```

```bash
node scripts/batch-move-agents.mjs plan.txt                    # check the plan and print what would happen
node scripts/batch-move-agents.mjs plan.txt --apply            # move; stop at the first failure
node scripts/batch-move-agents.mjs plan.txt --apply --hibernate-first --continue-on-error
```

- Before anything moves, the whole plan is checked: every agent is on this host, no agent is listed twice, every
  target is a peer in `hosts.json` (not this host) that answers, and no target has an agent with the same name. One
  problem and nothing moves.
- Without `--apply` it only prints the plan.
- A running agent is skipped (a move of a running agent is refused). With `--hibernate-first` each of its running
  sessions is hibernated through `POST /api/agents/{id}/hibernate` first.
- Each result (`moved`, `skipped`, `failed` with the reason) is printed and appended as a JSON line to
  `<plan>.results.jsonl` (or `--results FILE`). Run the same plan again to retry: agents it moved are skipped.
- It stops at the first failure, and also at a move that returns a warning (the agent may be on both hosts), unless
  `--continue-on-error` is given. The exit code is 1 when anything failed or it stopped.
- `--api URL` (or `AIM_BASE`) picks another local server than `http://localhost:23000`. A transfer can take many
  minutes for a large working folder; the script waits for it without a timeout.
