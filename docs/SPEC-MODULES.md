# AI Maestro Modules: how features plug into AI Maestro

**Status:** Built in 0.107.50 (2026-12-02), all three phases. Backlog: [F134](../backlog/F134-ai-maestro-modules.md).
Code: `lib/modules.mjs` (loader), `lib/module-host.mjs` (host API), `module-kit/fake-host.mjs` (for module tests).
Example: [23blocks-OS/aimaestro-module-example](https://github.com/23blocks-OS/aimaestro-module-example) (MIT).

A **module** is code that adds a feature to a running AI Maestro without changing AI Maestro's own code. Meetings and
the Jarvis cerebellum are modules today, but each one plugs in its own way. This spec makes one contract for all of
them, so our own teams and other people build features the same way, and a host owner can see what is installed and
why it works or does not.

## 1. Words

AI Maestro already has five ways to be extended. Each one has one job. This spec is about the fourth.

| Word | What it is | Runs where | Example |
|---|---|---|---|
| **Protocol** | An open wire format between systems | Anywhere | AMP (messages), AID (identity), ADP (devices), AFP (files), Agent Actions |
| **Agent program** | The coding agent that runs in a session | In the agent's tmux session | Claude Code, Codex, Pi |
| **Claude Code plugin** | Skills, hooks and scripts for the agent program | Inside the agent's program | `plugin/` (ai-maestro-plugins) |
| **Module** | Code that adds a feature to AI Maestro itself | In the AI Maestro server | meetings, jarvisbot, org-brain |
| **Agent type** | Data that says how an agent is made (prompts, skills, which parts it uses) | Read by the server; no code | `agent-type.json`, F133 |

We use **module**, not plugin, because "plugin" already means the Claude Code plugin in this repo, and modules already
live in `~/.aimaestro/modules/`.

## 2. Before this spec (0.107.48)

What each module did before 0.107.50; section 10 says what changed.

| Module | Loaded by | Contract | Problem |
|---|---|---|---|
| jarvisbot | `lib/jarvis-module.mjs` | `apiVersion` 2, `createParts(deps)`; `deps` is a set of host services (`lib/jarvis-deps.mjs`) | Good shape, but its own deps, its own path rule and its own global (`_speakingSides`) |
| meetings | `lib/meetings-module.mjs` | `apiVersion` 1, `createParts({ app, appDir })` returns `{ handleRequest, say, deviceOps, start }` | `app(rel)` imports **any** file of AI Maestro. The module imports 17 internal files (`lib/agent-registry.ts`, `lib/wake-chain.ts`, `services/mesh-feeds-service.ts`, ...). Renaming one of them breaks meetings, and nothing tells us. |
| org-brain | The meetings module, by path | Its own | AI Maestro does not know it is there |

Also hard-coded in the core, where a module cannot add to them: host capabilities (`lib/host-capabilities.ts`), mesh
feeds (`services/mesh-feeds-service.ts`), agent programs (`lib/program-names.ts`), and Settings panels.

## 3. The architecture

The design is a **microkernel**, which is also called a plugin architecture. AI Maestro is the core. Modules add
features through named **extension points**. Three well-known patterns make it work:

1. **Dependency injection.** A module does not import AI Maestro's files. It gets one object, the **host API**, as the
   argument of `createParts(host)`, and uses only that. This is constructor injection, without a container: the core
   builds the object once and passes it in. Tests pass a fake host. The Jarvis module already works like this.
   `app(rel)` in the meetings module is the opposite, a service locator: the module finds what it needs by path, so its
   real dependencies are hidden.
2. **Ports and adapters (hexagonal).** The host API is the port: a small, versioned set of functions (agents,
   messaging, devices, voice, secrets, mesh, log). Behind it, the core keeps its own files and can change them freely.
   When the inside changes, only the adapter changes, and the port stays the same.
3. **Declared contributions.** A module says what it adds in a manifest, as VS Code extensions do with their
   "contribution points". The core reads the manifest before it runs any code, so Settings and the doctor can show
   what a module provides and needs, even when the module fails to load.

In short: the module is given what it needs (injection), it can only reach the core through a stable surface (ports),
and it says up front what it adds (contributions).

## 4. The manifest

Each module has `aimaestro-module.json` at its root:

```json
{
  "module": 1,
  "name": "meetings",
  "version": "1.0.0",
  "label": "Meetings",
  "description": "Live meeting room with transcription, a coach that writes notes, and agents in the room",
  "entry": "index.mjs",
  "requires": {
    "hostApi": 1,
    "secrets": ["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "ASSEMBLYAI_API_KEY"]
  },
  "optional": {
    "modules": { "org-brain": 1 },
    "secrets": ["MEETING_CODE", "ANAM_API_KEY"]
  },
  "provides": {
    "routes": ["/meet", "/api/meetings/"],
    "lifecycle": true,
    "deviceKeys": ["room:", "roomchat:"],
    "capabilities": ["meetings", "publicMeetings", "lipSyncFace"]
  }
}
```

- `name`: lower case, letters, digits and `-`. It is also the folder name in `~/.aimaestro/modules/`.
- `requires.hostApi`: the major version of the host API it was built for (section 6).
- `requires.modules`: other modules it cannot run without, with their major version. `optional.modules`: ones it uses
  when present (meetings works without org-brain; its coach then has no company brains).
- `requires.secrets` and `optional.secrets`: vault names it reads or stores. `host.secrets.get` and `host.secrets.set` refuse any other name. It is a
  declaration for people (Settings shows it), not a sandbox (section 8).
- `entry`: the file AI Maestro imports, inside the module (jarvisbot's is `aimaestro/index.mjs`).
- `license` (optional): an SPDX name, as `MIT`. Settings shows it; the public list requires it.
- `lifecycle` and `services` are `true`; the other points are lists.
- `provides`: what the module adds, by extension point (section 5). The core refuses a contribution the manifest did not
  declare, and refuses two modules that claim the same route or capability.

## 5. Extension points

| Point | The part `createParts` returns | What it adds | Used by |
|---|---|---|---|
| `routes` | `handleRequest(req, res, pathname)` → true when it answered | HTTP routes under the declared prefixes | meetings, the example |
| `lifecycle` | `start(ctx)`, `stop()` | Start after the server listens; stop on shutdown (10 s each) | meetings, the example |
| `deviceKeys` | `say(agentId, key, text)`, `deviceOps()` | Speech and operations for device keys it owns (a meeting room) | meetings |
| `agentTypeParts` | the parts object (`handle`, `keepWarm`, ...) | The parts of an agent type (the Jarvis cerebellum) | jarvisbot |
| `capabilities` | `capabilities()` → `{ name: { can, why } }` | Host capabilities, which replace the core's own probe for those names | meetings, the example |
| `services` | `services: { ... }` | Functions other modules call through `host.modules.get(name)` | org-brain |
| `settings` | (a page under one of its `routes`) | A Settings panel: Settings → Modules shows that page in a frame, with `?theme=dark` | the example |
| `verifier` | `verify(credential, req)` → `{ ok, subject?, role?, why? }` | Decides whether a credential presented to the access token gate (F058, `lib/access-token.mjs`) is valid: asked when the shared token does not match, or about every credential when no shared token is set. A verifier **declared on disk** turns the gate on from the server's first request, before the module loads. One per host; the manifest says `"verifier": true` | tct-gate (The Company Tool, private) |
| `signInRoutes` | (paths under the module's `routes`) | The verifier module's sign-in pages (a start page, an OAuth callback): the only paths the gate leaves open for a module, and only while the module is loaded. Needs `verifier` | a company sign-in module |

Not added yet, because no module needs them: `feeds` (mesh feeds) and `programs` (a new agent program). A point is
added only when a real module needs it.

**The verifier** (added 2026-12-08 for tct-gate): the core's gate stays a gate, one shared token, constant time, no
accounts. A host that wants accounts installs one module that knows them. The gate hands the module the presented
credential (a Bearer or the `aimaestro_access` cookie) and the request, and takes `{ ok: true, subject, role }` as a
yes: the request passes with the header `x-aimaestro-access-subject` set to `{ subject, role }` (stripped from every
incoming request first, as the caller header is), so routes and modules can read who it was. `{ ok: false }`, `null`
or a throw is a no, counted like a wrong token. The module never sees the shared token. The access page's form asks
the verifier too, so a person may type a credential the module knows. Loopback, the signed AMP routes and the access
page stay open as the gate's own rules say. Three more rules, from the AI Maestro crew's requirements (2026-12-08):

- **A module adds ways in and never removes a check.** The verifier module's `signInRoutes` (its start page, an OAuth
  callback; each under one of its `routes`) are open paths of the gate while the module is loaded, so a person can
  reach them without a credential; its other routes, its settings page and its API stay behind the gate; no other path
  opens, and the shared token stays in force for everything else. A module cannot turn the token off.
- **Never open while the module is missing.** The server reads the manifests on disk before it listens
  (`verifierDeclared`): if any module declares a verifier, the gate is on from the first request. Until a verifier is
  loaded, and for as long as it fails to load (a manifest error, a throw in `createParts`, a clash, a missing secret),
  a credential the shared token does not match is refused with `verifier-unavailable`: 503 on HTTP, 401 on an upgrade.
  Loopback, the open paths and the shared token keep working.
- **A verified person is a member, not the owner** (2026-12-27, `docs/design/agent-creation-and-member-access.md`). The
  core limits what a member may do (`lib/member-access.mjs`). `role` is passed through in the subject header and nothing
  in the core reads it: no role makes a member an owner. A module's own routes check their caller themselves.
- **Fail closed.** A verifier that throws, answers nothing, or takes longer than 5 seconds is a no: the request gets 401.
  The gate logs the failure once a minute, without the credential.
- **No secrets in logs or answers.** The gate logs no credential, no cookie and no token; the only thing it writes about a
  verified person is the `x-aimaestro-access-subject` header with `{ subject, role }`.

**UI from modules** (decided 2026-12-02): a module's UI is always one of its own pages. AI Maestro never loads a module's
UI code into its own app, so a module keeps its own UI tools and versions and never needs AI Maestro rebuilt. Where a
module needs a piece of AI Maestro's UI, AI Maestro builds it and hands it over through `host.ui` (the live face today).

## 6. The host API

`createParts(host)` receives one object (`lib/module-host.mjs`). Version 1 holds what our three modules use:

| Group | Functions |
|---|---|
| `host.apiVersion`, `host.name` | `1`, the module's name |
| `host.hosts` | `selfId()`, `self()`, `isSelf(id)`, `get(id)`, `list()` |
| `host.agents` | `get(id)`, `getByName(name)`, `list()`, `create(req)`, `findInMesh(match)`, `ofPeers()`, `cerebellumOf(agent)`, `defaultDirectory(name)`, `registerHolds(holds)`, `runWakeChain(...)`, `avatarLoopPath(id, state)`, `setMcpServers(id, servers)` (a token only by a secret name the manifest declares), `getMcpServers(id)` (only its own entries) |
| `host.chat` | `append(agentId, entry)`: a line in the agent's chat, live to anyone who has it open |
| `host.speaking` | `handle(agent, event)`: give words to the agent's fast side; false when nothing took them |
| `host.voice` | `speakWith(text, voice)` (WAV files), `hearingLanguage(voice)` |
| `host.canvas` | `list(agentId)`, `get(agentId, file)` |
| `host.memory` | `recall(agentId, { query, limit, maxDistance })` |
| `host.secrets` | `get(name)` and `set(name, value)`, only for names the manifest declared. `set` returns nothing and never logs the value; storing grants nothing to an agent (`agents.setMcpServers` does, with the `secret.grant` check) |
| `host.capabilities` | `canRun(name)` → `{ can, why }` |
| `host.mesh` | `feed(name)`: this host's answer and the peers' copies |
| `host.modules` | `get(name)`: another loaded module's `services`, or null |
| `host.ui` | `faceScript()`: the live agent face as one browser script (`window.AIMaestroFace.mountFace(el, { src, readLevel, activity, alt })`, React from the page), built by AI Maestro |
| `host.log` | `info`, `warn`, `error`, tagged with the module's name |
| `host.dataDir()` | `~/.aimaestro/modules/<name>/data/`, made on first use |
| `host.appDir` | AI Maestro's checkout, read only. Prefer `host.ui`: a module that builds AI Maestro's files breaks when they move |
| `host.agentParts` | Only for a module that provides `agentTypeParts`: devices, voice and the agent's own environment (`lib/jarvis-deps.mjs`) |

Lookups are plain calls (a module uses them in hot paths); the rest return promises.

Rules:

- **Additive changes keep the version.** A new function or a new optional field is fine within version 1.
- **A removed or changed function bumps the major version.** For one minor release of AI Maestro after the bump, the core
  serves the old version too, so modules have time to move.
- **The host API is the only way in.** A module that imports AI Maestro files directly is not supported, and the
  checks in section 9 find it.

## 7. Lifecycle

1. **Discover.** Every folder in `~/.aimaestro/modules/` that has `aimaestro-module.json`.
2. **Check.** Read and validate the manifest. Check `hostApi`, required modules and their versions. A missing secret is
   not an error: it is a capability that says "cannot", with why.
3. **Order.** Required and present optional modules first. Modules that provide `agentTypeParts` come after the rest,
   because those parts take the device operations other modules add (a meeting room). A cycle, a missing required
   module, a wrong major version, or a route, capability or device key that another module already claims fails the
   module, with the reason.
4. **Create.** `createParts(host)`, with a time limit. A throw or a timeout fails this module only.
5. **Register.** The core registers only what the manifest declared.
6. **Start.** `start(ctx)` after the server listens. **Stop.** `stop()` on shutdown, with a time limit.

A module that fails never stops the server. The failure and its reason show in Settings → Modules, in
`GET /api/modules`, in `aimaestro-agent.sh module list`, and in the doctor.

A folder without `aimaestro-module.json` is not a module. (0.107.50 also loaded our jarvisbot and meetings folders from
before the manifest, the old way; 0.107.52 dropped that, once every host had the manifests.)

## 8. Trust

A module runs inside the AI Maestro server with the same rights as the server. That fits the security model
(`CLAUDE.md`): the host's owner chooses what to install, as they choose what to run on their computer, and the network
is the trust boundary.

So the manifest is a declaration, not a sandbox. Settings shows each module's source (repo and commit), what it
declares, and whether it loaded. Installing a module from a repo works like adding an agent type (F133): the owner adds
it on purpose, and it is pinned to a commit. Updating AI Maestro never moves a pinned module; only the owner does.

Out of scope for now: modules run in a separate process, or modules from people the owner does not trust. If that is
needed later, the host API can be served over HTTP or AMP to an out-of-process module without changing its shape.

## 9. Checks

- **Contract tests in AI Maestro.** `tests/modules.test.ts` covers the manifest check, ordering, clashes, cycles,
  timeouts, every extension point, and pin, update and remove. `tests/module-host.test.ts` holds the shape of host API v1.
- **A fake host for modules.** `module-kit/fake-host.mjs` has the same shape as the real one (a test checks it). Module
  repos import it from an AI Maestro checkout (`AIMAESTRO_DIR`), as the example module does.
- **No reaching in.** The meetings module's `tests/module-contract.test.ts` fails when a server file imports AI Maestro
  by path, and when the code reads a secret the manifest does not declare. The meeting page's live face comes from
  `host.ui.faceScript()` (0.107.55); before, the module bundled AI Maestro's `AgentFace` source from `host.appDir`.
- **The doctor** has a `modules` check: each module loaded or not, and why.

## 10. Phases (all done in 0.107.50)

1. **One loader.** `lib/modules.mjs` replaced `lib/jarvis-module.mjs` and `lib/meetings-module.mjs`. Manifests for
   jarvisbot (1.5.0), meetings (1.0.0) and org-brain (1.0.0). Settings → Modules, `GET /api/modules`, the doctor check.
2. **Host API v1.** `lib/module-host.mjs`. The meetings module moved off `app(rel)` (its 17 internal imports) and
   reports its own capabilities; org-brain provides `services`, which meetings gets through `host.modules`; jarvisbot
   takes `host.agentParts`.
3. **Public.** The contract (this document), the fake host, the MIT example module, `POST /api/modules { repo, ref? }`
   (clone, check the manifest, install packages without install scripts, load at the next restart), and
   `aimaestro-agent.sh module list|add` (plugin 1.19.43).
4. **Update and remove** (0.107.51). A module added from a repo is pinned (a detached checkout at a commit), and
   `update-aimaestro.sh` pulls only module checkouts on a branch (our own modules follow `main`). The operator moves a
   pinned module: `GET /api/modules/<name>/update` shows the newer commit and what changed, `PATCH { commit }` applies
   it after checking the manifest at that commit (a branch checkout only fast-forwards), `DELETE` removes the folder.
   In Settings → Modules and with `aimaestro-agent.sh module update|remove` (plugin 1.19.44). Each takes effect at the
   next restart.

5. **The verifier point** (2026-12-08). `verifier` in `POINTS`, one per host, `combineParts` exposes `hasVerifier`,
   `verifierName` and `verify`; the access token gate asks it (`lib/access-token.mjs`, `getVerifier`). Host API stays
   at 1: nothing was added to the host object.

Each release is announced. Our own modules come first, as the proof that the contract carries real features.

## 11. Packages

A module can also be installed from a **package**: one signed file, for people who must not get the module's repo
(the commercial modules: testers and customers get a package, never repo access). A repo install (section 10) stays the
way for open modules and for development.

### The file

`<name>-<version>.aimaestro-module.tgz`, a gzip tar archive. At its root:

- the module's files, as they are in the module folder (the manifest `aimaestro-module.json` included);
- `aimaestro-package.json`, the index:
  `{ "package": 1, "name", "version", "publisher", "created", "files": { "<path>": "<sha256 hex>", ... } }`.
  `files` lists every other file in the archive, with forward slashes, and nothing else;
- `aimaestro-package.sig`: the publisher's Ed25519 signature over the exact bytes of `aimaestro-package.json`, base64.

No symbolic links, no device files, no absolute or `..` paths. The packages the module needs (`package.json`
dependencies) are not in the archive: they are installed at install time, without install scripts, as for a repo.

### Publishers

A publisher is a name and an Ed25519 public key. AI Maestro has one built in, `23blocks`. A host's owner can trust more
in `~/.aimaestro/module-publishers.json`: `[{ "id", "name", "publicKey" }]` (the raw 32-byte key, base64). An unknown
publisher, a bad signature, a file whose hash differs, a missing file or an extra file: the package is refused and
nothing on the host changes.

### Install

`POST /api/modules/package` with the file as the body (`Content-Type: application/gzip`), or `{ "url": "https://..." }`;
Settings → Modules → **Add from package**; `aimaestro-agent.sh module add <file.tgz | https://...tgz>`. The server reads
the index and the signature first, checks them, and only then unpacks the rest; then the hashes and the manifest are
checked (as for a repo: `checkManifest`, host API). The folder gets `.aimaestro-package-source.json`: the version,
publisher, the archive's sha256 and the list of files it installed. It loads at the next restart.

A newer package of an installed module **updates** it: only when the installed copy came from a package of the same
publisher. The files the old package installed are replaced; other files in the folder (the module's own data) stay.
A git checkout of the same module is never overwritten (409). Remove works as for a repo.

### Build

`node scripts/module-pack.mjs <module folder> [--out <folder>]` in AI Maestro, with the publisher's private key (PKCS#8
PEM) in `AIMAESTRO_MODULE_SIGNING_KEY` and its id in `AIMAESTRO_MODULE_PUBLISHER` (default `23blocks`). For 23blocks the
key lives in the vault: `aim-secret exec --use AIMAESTRO_MODULE_SIGNING_KEY -- node scripts/module-pack.mjs <folder>`.
The module's `module-package.json` says what goes in: `{ "include": [globs], "exclude": [globs] }` over the files git
tracks, so local data never leaks into a package. JavaScript (`.mjs`, `.js`, `.cjs`) is minified with esbuild, file by
file, so paths and imports stay as they are. Other files are copied as they are: markdown skills and prompts stay
readable, because Claude reads them. Their protection is the license, not the format.

### Not in packages (yet)

A license key per customer (an expiry, a number of hosts) is the next step; the index has room for it. Until then a
package works on any host that has it, and the trial terms say who may have it.

## 12. Open decisions

- ~~Settings panels and other UI~~ (decided 2026-12-02): pages a module serves, framed in Settings; AI Maestro's own
  pieces through `host.ui` (section 5).
- ~~A public list of modules~~ (decided 2026-12-02): a curated list,
  [23blocks-OS/aimaestro-modules](https://github.com/23blocks-OS/aimaestro-modules), one JSON file; authors add a
  module by pull request. CI checks each entry: a public repo with a LICENSE file, the manifest passes `checkManifest`
  at the listed commit, and `createParts` returns against the fake host. Listed is not a security review, and the list
  says so. A page on the website can read the same file later.
- ~~Licence guidance~~ (decided 2026-12-02): any licence may run; a listed module declares one (`license`). AI Maestro is
  MIT and a module reaches it only through the host API, so authors choose freely, commercial included. We recommend MIT;
  our public modules use it.
- ~~Naming an agent type plus its module a "framework"~~ (decided 2026-12-02): no new word, because "framework" already
  means AI Maestro with its protocols, and lolabot. An agent type names the modules it needs instead:
  `"requires": { "modules": { "jarvisbot": 1 } }` in `agent-type.json` (the built-in Jarvis type has it too), and Settings
  shows the ones a host lacks (0.107.54).
