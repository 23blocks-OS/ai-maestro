# Connect email from one page: Settings → Email (F170)

**Status: Proposed. For the operator's review before code.** Backlog: [F170](../../backlog/F170-email-settings-page.md).

## The goal

A person installs AI Maestro, on any computer, anywhere. They open **Settings → Email**, sign in to their mailbox,
pick which agent gets each address, and mail starts to arrive at their agents. They do not open a terminal, edit a
file, build a server image or ask another team for help.

Today the same result takes a terminal, a hand-written `routing.yaml`, a credentials file, a `.env` file, a pm2
command or a VM image, a one-time AMP registration from a setup machine, and a 15-step checklist
(`email-gateway/docs/IMAP-SMTP-TIMERS-SPEC.md` section 7 in 23blocks-OS/aimaestro-gateways). This spec replaces all of
that with one page.

The page does not add a new mail engine. It runs the email gateway that exists today (23blocks-OS/aimaestro-gateways,
folder `email-gateway`, version 0.2.17 or later, which passed a 15-point security review) and writes its settings for
the person.

## Contents

1. What the person sees
2. What happens underneath
3. Settings the page writes (field by field)
4. Security
5. More than one host
6. Failure cases
7. Moving an existing setup to the page
8. Test plan
9. Rollout
10. Effort
11. Work in the gateway repository
12. Open questions for the operator

---

## 1. What the person sees

### 1.1 First visit: nothing is connected

Settings has a new item, **Email**, between Registrations and Domains. It uses the same layout, cards and buttons as
the other Settings sections. All text goes through `t()`, with Spanish in `lib/i18n/es.json` (formal "usted").

```
Settings › Email                                                     Host: [ this computer ▾ ]

  Connect a mailbox so your agents can read and answer email.

  ┌───────────────────────────────────────────────────────────────────────────────┐
  │  [ G  Sign in with Google ]      (coming in phase 2)                          │
  │  [ ⊞  Sign in with Microsoft ]   (coming in phase 2)                          │
  │  [ ✉  Other provider, or Google with an app password ]                        │
  └───────────────────────────────────────────────────────────────────────────────┘

  Nothing reads your mail until you turn an address on. You can try every address in
  Trial first: Trial shows what would arrive, and delivers nothing.
```

The host picker is new on this page (most Settings sections manage only the host they are opened on). It is there
because the gateway runs on one host (see section 5).

### 1.2 Connect with a password (phase 1, works on day one)

The person clicks **Other provider, or Google with an app password**. The form:

```
  Connect a mailbox

  Email address        [ desk@acme.example              ]
  Password             [ ••••••••••••••••               ]   (an app password for Google, Yahoo, iCloud, Fastmail…)

  ▸ Server settings (filled in for you when we know your provider)
      Incoming (IMAP)  [ imap.gmail.com ]  port [ 993 ]   SSL/TLS
      Outgoing (SMTP)  [ smtp.gmail.com ]  port [ 465 ]   SSL/TLS
      User name        [ desk@acme.example ]  (usually the email address)

  How to make an app password for Google ›                  [ Cancel ]  [ Connect ]
```

- The page fills in the servers from the address's domain when it knows the provider (a short built-in list:
  Google, Yahoo, iCloud, Fastmail, Zoho; and the domain's MX records, for a Google Workspace domain that is not
  `gmail.com`). The person changes them only for other providers.
- For Google the page shows a short help: turn on 2-Step Verification, then make an app password. If the Workspace
  admin turned app passwords off, the page says so in plain words and points to phase 2 (Sign in with Google).
- Microsoft mailboxes (Microsoft 365 and Outlook.com) do not accept passwords for IMAP any more. When the domain's MX
  is Microsoft's, the page says: "Microsoft mailboxes need Sign in with Microsoft" and does not offer the form. This is
  honest, and it saves the person a failed try.

When the person clicks **Connect**:

1. The page sends the password to AI Maestro once. AI Maestro puts it in the vault at once. The page clears the field.
2. AI Maestro installs the email gateway if it is not installed yet (a progress line: "Installing the email
   service… 40 s").
3. AI Maestro checks the mailbox: it signs in, reads the folder list and the last 200 message headers (never a body),
   and signs out. It changes nothing in the mailbox.
4. The page shows the result:

```
  ✓ Connected to desk@acme.example
    Inbox: 12,408 messages · Spam folder found · Your provider's mail check: mx.google.com

  We found these addresses in your recent mail. Pick an agent for each one:
    sales@acme.example      (31 mails)
    support@acme.example    (54 mails)
    quotes@acme.example     (4 mails)
    desk@acme.example       (118 mails)
    [ + Add an address ]
                                                                       [ Continue ]
```

The address list comes from the `To`, `Cc` and `Delivered-To` headers of the last 200 mails, only on the mailbox's
own domain. The page shows addresses and counts, never subjects or senders. The person can add an address by hand
(an alias that got no mail yet, or a Bcc-only alias).

If something fails, the page says what to do, for example: "Google refused the password. Make a new app password
and paste it here. (Your normal Google password does not work here.)" Section 6 has the full list.

### 1.3 The mailbox page

After Continue, and on every later visit:

```
Settings › Email                                                     Host: [ this computer ▾ ]

  desk@acme.example                                      ● Connected · checked 2 min ago
  Gmail · Inbox · mail waiting: 0                       [ Check now ]  [ Change password ]  [ Disconnect ]

  Address                  Agent                   Receive               Send        Trial, last 24 h
  ───────────────────────────────────────────────────────────────────────────────────────────────────
  sales@acme.example       [ acme-sales ▾ ]        ( Off | Trial | Live )  ( Off | On )   9 would arrive
  quotes@acme.example      [ acme-sales ▾ ]        ( Off | Trial | Live )  ( Off | On )   1 would arrive
  support@acme.example     [ acme-support ▾ ] ⚡    ( Off | Trial | Live )  ( Off | On )   —  (Live)
  desk@acme.example        [ acme-desk ▾ ]         ( Off | Trial | Live )  ( Off | On )   22 would arrive
  All other mail           [ acme-desk ▾ ]         ( Off | Trial | Live )                 3 would arrive
  [ + Add an address ]

  ⚡ = urgent. Click an address for its rules.

  ▸ Rules for the whole mailbox
  ▸ Who may receive mail from your agents
  ▸ Advanced
  ▸ Recent changes (who changed what, and when)

  [ + Connect another mailbox ]
```

**The agent dropdown** lists every agent the person can pick: agents on this host, agents on the other hosts of
this AI Maestro network, and remote agents (in their own machine). Each shows its host in grey, for example
`acme-sales · office-mac`. See section 5.

**Receive** has three positions:

| Position | What happens to mail sent to this address |
|---|---|
| Off | The agent gets nothing. The mail stays in the mailbox as before. |
| Trial | The agent gets nothing. The page counts what would have arrived ("9 would arrive"), per address, with no subjects and no bodies. |
| Live | The agent gets each new mail as a message. Mail that came before the switch is not delivered. |

When the person moves an address to Live, the page asks once: "From now on, new mail to sales@acme.example goes to
acme-sales. Mail that is already in the mailbox is not sent. Turn on?" There is nothing else to do. Section 2.6
says how the cut-over works underneath.

**Send** is Off or On. On means the agent can send mail with this address as the sender. It is available only
when Receive is Live (the gateway ties the two together today; see section 11 item G5). With Send on, the page
reminds the person once per address: "In Gmail, add sales@acme.example under Settings → Accounts → Send mail as, or
Gmail will send it from desk@acme.example." The page then sends one test mail from the address to the mailbox itself
and shows the `From` that arrived.

**Mail to an address that is not in the list** goes to the row "All other mail". It has its own agent and switch.

### 1.4 The rules of one address

Click an address to open its rules. Each control is a plain sentence.

```
  sales@acme.example → acme-sales

  [x] Also send a copy to    [ acme-manager ▾ ] [ + ]
  [ ] This address is urgent: if nobody answers in [ 15 ] minutes, tell [ acme-ops ▾ ]
  Mail from a sender goes to another agent:
       [ @bigcustomer.example ] → [ acme-key-accounts ▾ ]           [ remove ]
       [ + Add a sender rule ]
  Mark as urgent when the sender is [ @monitor.example ] and the subject starts with [ [ALERT ]
       at most [ 6 ] urgent mails an hour                            [ + Add ]
  Agents that may send as this address:  [ acme-sales ▾ ] [ + ]
  Check this address every  ( 5 minutes | 30 minutes )   ( always | business hours only )
```

Sender rules apply only when the mail provider proved the sender is real (the gateway reads this from the mail's
authentication headers). The page says so under the rules in one line.

### 1.5 Rules for the whole mailbox

```
  Senders you trust fully (your own team)       [ @acme.example ] [ + ]
  Keep the whole text of mail from              [ forms@acme.example ] [ + ]
  Spam folder                                   ( Ignore | Count only | Deliver )
  Tell these agents about bounces               [ acme-ops ▾ ]
  Tell these agents about spam complaints       [ acme-ops ▾ ]
  Pause these agents (their mail waits)         [ acme-away ▾ ]
  Daily mail report at [ 07:30 ] to             [ acme-ops ▾ ]
  Weekly sent report on [ Mon ] at [ 08:00 ] to [ acme-ops ▾ ]
  Business hours  [ Mon–Fri ] [ 08:00 ]–[ 18:00 ]  Time zone [ America/New_York ▾ ]
```

"Pause these agents" is the gateway's hold list: the agent gets nothing now, and when it leaves the list it gets the
mail it missed.

### 1.6 Who may receive mail from your agents

```
  ( Anyone )  ( Only these: )  [ @acme.example ] [ @partner.example ] [ + ]
```

This is the gateway's `allowed_recipients`. It applies to every address and every agent of this host's gateway.

### 1.7 Advanced

Collapsed. For the few who need it: the size caps, the number of retries before a mail is set aside, extra folders,
the check interval of the spam folder, and a **Download settings** button (the generated `routing.yaml`, without
secrets) for support.

### 1.8 Registration

On the managed path (this host runs the gateway) there is no approval step: the person clicked Connect, and that
click is the approval. AI Maestro registers the gateway's identity itself (section 2.5).

When the gateway runs somewhere else (section 2.8) and registers on this AI Maestro, a card shows at the top of the
Email page, with the same row and buttons as Settings → Registrations (the component is reused):

```
  A mail gateway asks to join: email-gateway@acme   from 10.0.0.42   2 min ago
                                                        [ Approve ]  [ Reject ]
```

### 1.9 Recent changes

A list of the last 50 changes: time, what changed in words ("sales@acme.example: Trial → Live"), and the address of
the browser that made it. Never a password or a mail. See section 4.

---

## 2. What happens underneath

### 2.1 Where the gateway runs: a child process of AI Maestro's server

Three options were weighed:

| Option | Good | Bad |
|---|---|---|
| **A. A child process that `server.mjs` starts and watches** | Works on every install (macOS, Linux, Windows, pm2 or not, desktop app, headless). One supervisor in code we own. The gateway keeps its own memory and crash boundary. | A restart of AI Maestro restarts the gateway (a few seconds without polling; the gateway keeps its place, so no mail is lost). |
| B. A module in `~/.aimaestro/modules` | Fits the module system. | Modules run inside the server process. A gateway leak or crash would hit AI Maestro, and the gateway's own memory limit (192 MB heap) would not hold. The person would also have to install a module first. |
| C. A pm2 app that AI Maestro starts | Restarts on its own, has logs. | Not every install has pm2 (desktop app, Windows, Docker). Two process managers to keep in step. |

**Decision: A.** `server.mjs` starts the gateway with `spawn(process.execPath, [...args])` (no shell), as a separate
Node process:

- Arguments: `--max-old-space-size=192 --import tsx src/server.ts` (the gateway's own memory ceiling: 256 MB
  resident, 192 MB heap). AI Maestro also checks the resident size every minute and restarts the gateway above
  320 MB, with a log line.
- Working folder: `~/.aimaestro/email-gateway/` (mode 0700), with `app/<version>/` (the code), `state/` (the
  gateway's `STATE_DIR`), `attachments/`, `routing.yaml` and `gateway.env` (no secrets).
- Port: a free port on `127.0.0.1`, chosen at start. The gateway binds only to loopback. Its admin API needs
  `ADMIN_TOKEN`; AI Maestro makes a random token, keeps it in the vault and passes it in the child's environment.
- Logs: the child's output goes to `~/.aimaestro/email-gateway/logs/gateway.log`, capped at 10 MB with one old copy
  (B013 rule). The gateway already keeps subjects, bodies and outside addresses out of its logs.
- Supervision: if the child exits, AI Maestro starts it again after 5 s, then 30 s, then 2 min, then every 5 min.
  After 5 exits in 10 minutes the page shows "The email service keeps stopping" with the last log lines (already
  free of mail content) and a **Restart** button.
- Shutdown: on server stop, AI Maestro sends SIGTERM and waits up to 10 s.
- Node version: the gateway needs Node 22.23.4 or later (or 24.22.1 or later). If AI Maestro's Node is older, the
  page says which version to install; it does not try to start.

**One gateway per host**, not per company. One AI Maestro host is one organization (one AMP tenant), and one gateway
holds any number of mailboxes. A person who wants two companies runs two AI Maestro installs, as today.

### 2.2 Install and update

- AI Maestro pins one gateway version in code: a release tag of 23blocks-OS/aimaestro-gateways and the SHA-256 of
  its tarball (`lib/email-gateway-release.json`).
- **Install** (first Connect): download the tarball from GitHub over HTTPS, check the SHA-256, unpack only the
  `email-gateway` folder to `app/<version>/`, run `npm ci --omit=dev --ignore-scripts` with `execFile` (argv, no
  shell). If the hash does not match, nothing is unpacked and the page says so.
- **Update**: when an AI Maestro release pins a newer gateway version, the page shows "An update for the email
  service is ready" and an **Update** button. Update installs the new version beside the old one, stops the old
  child, starts the new one, and checks `/health`. If the new one does not answer healthy within 2 minutes, AI
  Maestro starts the old version again and says so. The state folder is shared and the gateway keeps its format.
  Updates do not happen on their own, because a person should see the switch.
- Offline hosts: the page shows the download address and the expected hash, and an **Install from file** button.

### 2.3 Services and routes

All logic is in `services/email-gateway-service.ts`, pure functions that return `ServiceResult<T>`. The Next.js
routes under `app/api/email/` are thin wrappers, and `services/headless-router.ts` serves the same functions, so a
headless worker host can run a gateway and be managed from another host's page.

| Route | What it does |
|---|---|
| `GET /api/email` | Gateway state (not installed, installing, running, stopped, failing), each mailbox, each address, its switches, status and trial counts. Never a secret. |
| `POST /api/email/install`, `POST /api/email/update`, `POST /api/email/restart` | Lifecycle. |
| `POST /api/email/mailboxes` | Connect: takes the address, servers and password; stores the password in the vault; runs the check. |
| `POST /api/email/mailboxes/:name/check` | Sign in and read headers again (the "Check now" button). |
| `PUT /api/email/mailboxes/:name/password` | Replace the password. Write only. |
| `DELETE /api/email/mailboxes/:name` | Disconnect: stop, remove the mailbox from the settings, delete its secret from the vault. |
| `PUT /api/email/mailboxes/:name/addresses/:address` | Agent, rules, Receive and Send switches of one address. |
| `PUT /api/email/mailboxes/:name/settings` | The mailbox-wide rules of 1.5 and 1.6. |
| `GET /api/email/changes` | The change log. |
| `POST /api/email/import` | Section 7. |

There is no route that returns a password, an app password, a refresh token or the gateway's admin token.

### 2.4 How settings reach the gateway

AI Maestro keeps the page's settings in `~/.aimaestro/email/settings.json` (no secrets). From it, it writes the
gateway's three inputs:

1. `routing.yaml`: written with the `yaml` library from a typed object (never string building), then checked with
   the gateway's own validator before it is used (section 11, G3). A file the gateway would refuse is never
   written; the page shows the reason next to the control that caused it.
2. `gateway.env`: modes, paths, the AMP URL and identity names, `OUTBOUND_SOURCE=amp-pending`. No secrets.
3. The secrets (mailbox passwords, the gateway's AMP key, the admin token): read from the vault and given to the
   child at start, never written to `routing.yaml` or `gateway.env`. Today the gateway reads mailbox passwords only
   from a credentials file, so phase 1 writes that file at mode 0600 in a 0700 folder just before the start and
   deletes it as soon as the gateway answers `/health` (it reads the file once, at start). Section 11, G2 asks the
   gateway to read the credentials from an inherited pipe instead, so the file never exists.

After a change, AI Maestro restarts the gateway. A restart takes a few seconds; the gateway keeps its place in each
folder, and a mail in progress is at worst delivered twice (it de-duplicates by Message-ID), never lost. Section 11,
G4 adds a reload so most changes do not need a restart.

### 2.5 The gateway's identity on this AI Maestro

On the managed path AI Maestro registers the gateway in-process, with the same `registerAgent` function that
`POST /api/v1/register` runs, as `kind: 'assistant'` named `email-gateway`, as it already does for remote agents
(`docs/design/remote-agent-delivery.md`, "Its AMP identity"). The gateway's signing key is made by AI Maestro, stored
as a file at mode 0600 under `~/.aimaestro/email-gateway/keys/`, and passed as `AMP_SIGNING_KEY_FILE`. The API key
goes to the vault. `AMP_AUTO_BOOTSTRAP=false`, so a restart never registers a second identity.

Why not let the gateway register itself (`POST /api/v1/register`) and ask the owner to approve: on the managed path
it adds a step that proves nothing (the person who would approve is the person who just clicked Connect). Self
registration with approval stays for a gateway that runs elsewhere (1.8, 2.8).

The gateway reads agents' outbound mail from the AMP pending queue (`OUTBOUND_SOURCE=amp-pending`), not from a file
inbox. This matches the merged rule in `docs/SPEC-DELIVER-LOCAL.md`: an assistant registered through the AMP API, with
no folder and no session on the host, gets its messages through the relay queue. So the managed gateway and a gateway
on another machine read their mail the same way.

### 2.6 Off, Trial and Live, underneath

The gateway runs with `MAIL_IMAP_MODE=live` as soon as a mailbox is connected. The per-address switches are written as
follows:

| Page | Gateway settings |
|---|---|
| Off | The address is in a poll group with its route, and is not in `live_aliases`. The page hides its counts. (The gateway has no per-address "ignore". It logs one line per mail, with no content. Removing the address from the groups would not work: its mail would fall to "All other mail".) |
| Trial | The same as Off in the gateway. The page shows the counts from the gateway's log and `/health`. |
| Live | An entry in `live_aliases` with a `from_uid` above the gateway's place in the folder. |

**Going Live** (what the person no longer does by hand):

1. AI Maestro reads the folder's highest seen UID from `/health` (the cursor plus `pendingUids`) and sets
   `from_uid` to that value plus 1.
2. It writes the entry and restarts (or reloads) the gateway.
3. It reads `/health` again. If the gateway refused the entry (new mail arrived and the cursor already passed
   `from_uid`), AI Maestro picks a new `from_uid` and tries again, up to 3 times.
4. The page shows "Live since 14:32". Mail that arrived in the seconds between step 1 and the switch is counted as
   Trial, as for any mail before the switch.

There is no "old reader" to stop on a fresh install. For an install that moves from another reader (section 7), the
page shows the UID where the old reader must stop and waits for the person to confirm.

**Going back** (Live → Trial or Off): AI Maestro sets `until_uid` on the entry to the current highest UID, and
removes the entry once the cursor has passed it.

**First connect**: the first start on a mailbox with no state sets the place to the newest mail, so nothing old is
announced. No address is Live at that moment, so the gateway's "first run" guard (`MAIL_ALLOW_FIRST_RUN`) is never
needed.

**"All other mail"** is the `default: true` group and the `live_aliases` entry `alias: default`.

**Send On** writes a `send_as` entry for the address (its mailbox and its agents) and the mailbox's `smtp` server.
`MAIL_SMTP_MODE` is `live` when at least one address has Send on, and `off` otherwise.

### 2.7 Status in plain words

The page reads the gateway's `/health` (through AI Maestro, which keeps the admin token) every 30 s while it is open,
and once a minute in the background for the Settings badge and for the Doctor.

| `/health` says | The page says |
|---|---|
| mailbox `ok`, `lastLoginOkAt` recent | Connected · checked 2 min ago |
| `pendingUids` > 0 | Mail waiting: 3 |
| `login-backoff` | "Your provider refused the password 3 times. We stopped for an hour so the account is not locked. [Change password]" |
| `config-error at <path>` | The control that matches `<path>`, in red, with what to change |
| `state-error` | "The email service lost its place. [Start from now] skips mail that came while it was stopped." (This is the gateway's `MAIL_ALLOW_FIRST_RUN`, used once, with the person's click.) |
| `deadLettersOpen` > 0 | "2 mails could not be delivered after 5 tries. They are still in your mailbox." |
| `heldOpen` > 0 | "14 mails wait for paused agents." |
| outbound `retryBacklog` > 0 | "2 mails are waiting to be sent; your provider is slow to answer." |

Trial counts per address come from the gateway's shadow log lines (alias, agent, no content), summed by AI Maestro
for the last 24 hours. Section 11, G6 asks the gateway to count them in `/health` instead, so AI Maestro does not
parse logs.

The Doctor (Settings → Doctor) gets one check: "Email: the email service is healthy", with the same words.

### 2.8 A gateway that runs elsewhere

A hosting platform (for example a company's own always-on "front desk" machine) can still run the gateway. Then
this host does not run a child process. The page shows:

```
  desk@acme.example                       ● Connected · hosted elsewhere (front desk)
```

and the same table. For this, the page talks to a small **gateway settings API** instead of local files:

- `GET /settings` and `PUT /settings`: the same settings document AI Maestro keeps in `settings.json` (no secrets).
- `PUT /secrets/<name>`: write only.
- `GET /health`: as today.

The managed child does not need this API (AI Maestro writes its files directly). A platform that hosts gateways
implements it, with its own token, which AI Maestro keeps in the vault. Today the front desk runs the gateway with
`SETTINGS_READ_ONLY=true` and takes settings only from a disk written at boot, so this path needs work on the
platform side. That is phase 3, and it is an open question (12, Q6).

---

## 3. Settings the page writes (field by field)

From the gateway's schema (`src/mail-config.ts`, `src/config.ts`, the README and
`docs/IMAP-SMTP-TIMERS-SPEC.md` 3.9), version 0.2.17.

### 3.1 `routing.yaml`

| Field | Control on the page | Notes |
|---|---|---|
| `routes.<addr>.agent` | Agent dropdown of the address | Written as the full AMP address `name@<org>`, so agents on other hosts resolve (section 5). |
| `routes.<addr>.agents` | "Also send a copy to" | The first agent owns the address. |
| `routes.<addr>.urgent` | "This address is urgent" | |
| `routes.<addr>.from_rules` | "Mail from a sender goes to another agent" | `from` is an exact address or `@domain`. |
| `routes.<addr>.urgent_rules` | "Mark as urgent when…" | `max_per_hour` is required; the page fills 6. |
| `defaults.<tenant>.agent` | Not shown | The page always sets `default_agent` per mailbox ("All other mail"), so the tenant default is not needed. Imported files keep theirs. |
| `imap.timezone` | Time zone (1.5) | Defaults to the host's zone. |
| `imap.business_hours` | Business hours (1.5) | |
| `imap.schedules` | "Check this address every" | The page makes the four schedules (5 or 30 minutes, always or business hours) and uses them by name. |
| `imap.hold` | "Pause these agents" | |
| `imap.mailboxes.<name>` | One mailbox card | `<name>` is made from the address (`desk-acme-example`). |
| `.tenant` | Not shown | This host's organization. |
| `.host`, `.port` | Server settings, incoming | |
| `.smtp.host`, `.smtp.port` | Server settings, outgoing | Written only when an address has Send on. |
| `.credential` | Not shown | Same as the mailbox name; the value is in the vault. |
| `.authserv_id` | Not shown, filled by the check | The check reads the `Authentication-Results` server name from recent mail (`mx.google.com` for Google). If it finds none or more than one, the page asks the person to pick, in plain words ("Which server checks your incoming mail?"). |
| `.folder` | Advanced | Default `INBOX`. |
| `.spam` | "Spam folder" (1.5) | `folder: auto`. "Deliver" also adds the spam folder's `live_aliases` entries when an address goes Live. |
| `.default_agent` | "All other mail" row | |
| `.operator_senders` | "Senders you trust fully" | These senders' mail is not wrapped as outside content. The page warns: "Only your own team." |
| `.full_body_senders` | "Keep the whole text of mail from" | |
| `.alerts.bounce`, `.alerts.complaint` | 1.5 | |
| caps (`max_*`) | Advanced | Defaults kept unless changed. |
| `.groups` | Not shown | Made from the "Check every" choice of each address, plus one `default: true` group. |
| `.live_aliases` | Receive switch | Section 2.6. Never edited by hand. |
| `imap.outbound.send_as` | Send switch and "Agents that may send as this address" | |
| `imap.outbound.allowed_recipients` | "Who may receive mail from your agents" | |
| `imap.timers.watchdog` | "If nobody answers in N minutes, tell…" | `escalate_to` is the union of the agents chosen there; `ack_within` the shortest time chosen. The gateway has one watchdog for all urgent addresses, so the page shows one time and one list when more than one address is urgent. `poll_stale_after` and `cursor_stuck_after`: Advanced. |
| `imap.timers.postmaster_digest` | "Daily mail report" | |
| `imap.timers.sent_report` | "Weekly sent report" | |
| `imap.heartbeat` | Not shown | Only for a platform (`PLATFORM_URL`). |

### 3.2 `gateway.env`

| Key | Value |
|---|---|
| `PORT`, `BIND_ADDRESS` | A free port, `127.0.0.1` |
| `AIMAESTRO_URL`, `AMP_MAESTRO_URL` | `http://127.0.0.1:<AI Maestro port>` |
| `AMP_AGENT_ADDRESS`, `AMP_TENANT`, `AMP_SIGNING_KEY_FILE`, `AMP_AUTO_BOOTSTRAP=false` | From 2.5 |
| `OUTBOUND_SOURCE` | `amp-pending` |
| `MAIL_IMAP_MODE` | `live` with a mailbox, `off` with none |
| `MAIL_SMTP_MODE` | `live` if any address has Send on, else `off` |
| `STATE_DIR`, `ATTACHMENTS_PATH`, `ROUTING_FILE`, `CREDENTIALS_FILE` | Under `~/.aimaestro/email-gateway/` |
| `SETTINGS_READ_ONLY` | `true`: the gateway's own admin UI must not change settings behind the page. |
| `OPERATOR_EMAILS` | Empty (the page uses `operator_senders` per mailbox) |
| `MAIL_ALLOW_FIRST_RUN`, `IMAP_SEED_FILE` | Set for one start only, by the "Start from now" button or by an import (section 7) |
| `PLATFORM_URL`, `COMPANY_ID` | Unset (managed path) |
| Mandrill keys, `EMAIL_SPAM_DROP_SCORE` | Not used. The page connects mailboxes by IMAP and SMTP only. Mandrill stays a file-only setup for those who have it. |

### 3.3 Secrets (in the vault, never shown again)

| Vault name | What |
|---|---|
| `AIM_EMAIL_<MAILBOX>_PASSWORD` | The mailbox app password (phase 1) |
| `AIM_EMAIL_<MAILBOX>_OAUTH` | The OAuth refresh token (phase 2) |
| `AIM_EMAIL_GATEWAY_AMP_KEY` | The gateway's AMP API key |
| `AIM_EMAIL_GATEWAY_ADMIN_TOKEN` | The gateway's admin token |

### 3.4 The agent's own email addresses

AI Maestro already stores email addresses on an agent (`app/api/agents/[id]/email/addresses`, the email index
`GET /api/agents/email-index`, `docs/AGENT-EMAIL-IDENTITY-SPEC.md`). The gateway uses that index only for an address
with no route. The page writes a route for every address, so routing never depends on the index.

When the person picks an agent for an address, the page also adds the address to that agent's email addresses (on
the agent's own host, through the same API). This keeps one picture: the agent's profile shows its addresses, the
index stays right, and the global uniqueness check catches an address that another agent already owns before
anything is written. When the address is removed or moved, the page updates both. This is an open question (Q5).

---

## 4. Security

### 4.1 Who can use the page

AI Maestro has no login, by design: the network is the trust boundary (the local network and Tailscale), and the
optional access token (F058) guards a host that is open to the internet. This spec does not change that and adds no
accounts. What it means for this page:

- **Anyone who can open AI Maestro can change where mail goes**, turn an address Live, add a sender rule, or
  disconnect a mailbox. This is the same trust that already lets them type into any agent's terminal. With the F058
  token on, the page is behind the token like every other page.
- **Nobody can read a password back**: not from the page, the API, the logs, `/api/email`, the gateway's
  `/api/config` or its `/health`. A changed password is replaced whole.
- **Every change is logged** (`~/.aimaestro/email/changes.jsonl`, append-only from the app, kept 1 year): time, the
  browser's IP address, the change in words, the before and after values, never a secret and never mail content.
  The page shows the last 50 (1.9).
- **The risky changes ask first**: turning an address Live, Send On, "Anyone" as recipients, adding a trusted sender,
  and Disconnect.
- **The mailbox is read-only for the gateway**: it opens folders with EXAMINE and fetches with `BODY.PEEK`. It never
  marks, moves or deletes mail.

### 4.2 Where the secrets are, and who could read them

- The password goes from the form to AI Maestro once, then into the vault (Keychain, libsecret, DPAPI, or the
  encrypted file). The form field is cleared. It is not saved in the browser, the draft store or the change log.
- When the vault cannot write (for example, macOS Keychain from a pm2 process outside the login session), the page
  shows the vault's own plain-language fix (`explainBackendFailure`) and does not store the password anywhere else.
- **Limit, stated honestly (B021):** every agent on a host runs as the same OS user as AI Maestro, so an agent that
  goes looking can read any secret on that host, the mailbox password included (for example through `aim-secret exec`
  or the Keychain). The vault keeps secrets out of chats, logs and process lists; it does not keep one agent from
  another. A company that does not want its agents' host to hold the mailbox password runs the gateway elsewhere
  (2.8). The page says this in one line under the password field.
- The temporary credentials file of phase 1 (2.4) exists for a few seconds at mode 0600 in a 0700 folder. G2 removes
  it.

### 4.3 Injection and untrusted input

- Every external command is `execFile`/`spawn` with an argument list, never a shell string: `npm ci`, `tar`, the
  gateway process.
- Every value the page writes is checked before it reaches a file: addresses (one address, no line breaks), agent
  names (`^[a-zA-Z0-9_-]+$`, the gateway's rule), host names and ports, times and zones. YAML is written from objects
  with the `yaml` library.
- Server names typed by the person are used only as IMAP/SMTP hosts with TLS and a checked certificate. AI Maestro does
  not fetch them over HTTP.
- The header scan of the check (1.2) returns only addresses on the mailbox's own domain, counts and the
  authserv-id. Mail content never reaches AI Maestro's server except as the messages the person turned on.
- Mail the agents get is outside content: the gateway wraps it, scans it for prompt injection, and quarantines risky
  attachments, as today.

---

## 5. More than one host

**Which host runs the gateway.** The host chosen in the page's host picker. The page recommends the host that is
always on. A mailbox is connected on one host only: before it connects, AI Maestro asks the other hosts of the
network (`GET /api/email` on each host; that route answers for its own host only and never calls other hosts, so
hosts cannot call each other in a loop) and refuses with "This mailbox is already connected on office-mac"
if one has it. Two gateways reading the same mailbox would deliver every mail twice.

**Which agents can be picked.** Every agent of this organization: local agents, agents on other hosts of the
network (the same peer list the agent list uses), and remote agents in their own machines. The dropdown shows each
agent's host.

**How mail reaches an agent on another host.** The gateway sends each mail as a signed AMP message to its own AI
Maestro (`POST /api/v1/route`), addressed to the agent's full AMP address. That AI Maestro delivers it locally, or
forwards it to the agent's host through the normal AMP routing, the same path any agent-to-agent message takes. A
remote agent gets it through its relay queue, and a suspended remote agent is woken (F163). The gateway does not
need to know where an agent lives.

**How an agent on another host sends mail.** The agent sends its `emailReply` AMP message to the gateway's address
(`email-gateway@<org>`). AMP routing brings it to the gateway's host, where it waits in the gateway's queue. The
gateway's send-as check compares the full AMP address of the sender, so it holds whatever host the agent is on.

**Headless hosts.** A worker host in headless mode runs the gateway the same way (the supervisor is in `server.mjs`,
and the routes are in `headless-router.ts`). It is managed from the page of any host with a UI, through the host
picker.

**Moving the gateway to another host.** Phase 1: Disconnect on the old host, Connect on the new one. The new gateway
starts at the newest mail; the page tells the person that mail that arrives during the move is not delivered and
offers to keep Trial on the new host until they switch. A "Move to host" button that carries the gateway's place is
later work (it needs `IMAP_SEED_FILE` from the old state).

---

## 6. Failure cases

| What goes wrong | What the person sees | What happens |
|---|---|---|
| Wrong password or app password | "Your provider refused the password." + the provider's help link | Nothing is stored. |
| Google: app passwords turned off by the admin | "Your Google admin turned off app passwords. Use Sign in with Google (phase 2), or ask the admin." | |
| Microsoft mailbox | "Microsoft mailboxes need Sign in with Microsoft." | Form not offered. |
| IMAP turned off in the mailbox | "IMAP is off for this mailbox. In Gmail: Settings → Forwarding and POP/IMAP → Enable IMAP." | |
| Server name or port wrong, or TLS certificate bad | "Could not reach imap.example.com on port 993." / "The server's certificate is not valid." | Never falls back to plain text. |
| No `Authentication-Results` found in recent mail | "We could not tell which server checks your mail. Pick one:" with the names found | Sender rules and trusted senders stay off until set. |
| Vault cannot write | The vault's own fix (4.2) | Nothing is stored elsewhere. |
| Download of the gateway fails or the hash does not match | "Could not install the email service: …" + Retry, + Install from file | Nothing unpacked. |
| Node too old | "The email service needs Node 22.23.4 or later." | Not started. |
| Gateway keeps crashing | "The email service keeps stopping." + last log lines + Restart | Backoff (2.1). |
| Going Live refused 3 times (busy mailbox) | "Mail is arriving fast. Try again in a minute." | The address stays Trial. |
| An agent is deleted or renamed | The address row turns red: "acme-sales does not exist any more. Pick an agent." | Until fixed, its mail goes to "All other mail" (the gateway retries a route to a missing agent; the page rewrites the route at once). |
| The agent's host is offline | Nothing on the page; AMP queues the message on the way | Delivered when the host is back. |
| Gmail sends from the mailbox, not the alias | The Send test (1.3) shows the wrong `From` and the fix | |
| Provider other than Gmail: sent mail missing from the Sent folder | A one-time note when Send turns on: "Your provider may not keep a copy in Sent." | The gateway does not write to the mailbox (read-only). |
| AI Maestro restarts | Nothing | The gateway restarts with it and continues from its place. |
| The state folder is lost | "The email service lost its place." + Start from now | 2.7 |
| Two hosts try to connect one mailbox | "Already connected on office-mac." | 5 |

---

## 7. Moving an existing setup to the page

For installs that run the gateway by hand today (a `routing.yaml`, a credentials file and a `.env`, for example a
company's front desk):

1. In Settings → Email, the person clicks **Import an existing setup** and picks the three files (upload in the
   browser; no path on the server is read).
2. AI Maestro validates `routing.yaml` with the gateway's validator and shows what it found in the page's own words:
   mailboxes, addresses, agents, rules, which addresses are Live. Settings the page has no control for (Mandrill,
   `defaults`, extra folders, a heartbeat) are kept as they are and listed as "kept from your file".
3. Secrets from the credentials file go straight into the vault. The file is not kept.
4. The gateway's place in each folder: the person also uploads the old `imap-state.json` (or the page reads the old
   gateway's `/health` if it can reach it), and AI Maestro passes it as `IMAP_SEED_FILE` for the first start, so the new
   gateway starts where the old one stopped. Without it, every address starts in Trial.
5. Every address that was Live in the old setup starts in Trial on the page, with a note "was Live in your old
   setup". The person moves them to Live one at a time; for each one the page shows the UID where the old gateway must
   stop (2.6). The old gateway keeps running until the last address moved.
6. The import runs once per mailbox. Afterwards the page is the only place to change the settings.

The older `tools/email-bridge` (a single-mailbox IMAP notifier) is not imported. The page shows "An email bridge is
also running for this mailbox" if it finds one in the process list, and tells the person to stop it after the
addresses are Live, so agents are not told twice.

---

## 8. Test plan

Unit (vitest, in this repository):

- Settings → `routing.yaml` for every row of section 3, and the result passes the gateway's validator (the validator
  is imported from the pinned gateway version in the test).
- Off, Trial, Live and back, with the `from_uid` and `until_uid` rules, a refused entry and the 3 retries (fake
  `/health`).
- No route returns a secret: a test calls every `/api/email` route and checks no vault value appears in any answer or
  log line.
- Every external command is argv: a test fails if `email-gateway-service.ts` or the supervisor imports `exec` or uses
  `shell: true`.
- Input checks: an address with a line break, an agent name with a space, a port out of range are refused.
- The supervisor: restart backoff, the 5-in-10-minutes stop, the memory restart, SIGTERM on shutdown, the rollback of
  a failed update.
- Headless routes match the Next.js routes (as for every new route, B012).
- The change log: every write adds one line; no secret in it.
- i18n: every new string has a Spanish entry (the existing i18n test).

Integration (the gateway's fake IMAP and SMTP servers, `src/__tests__/fake-imap.ts`):

- A person's path from an empty install: Connect with a password, the check finds three addresses, pick agents, Trial
  shows counts, Live delivers the next mail to a local agent and to an agent on a second test host, Send On sends with
  the alias as `From`.
- Restart of AI Maestro in the middle of a delivery: no mail lost, at most one duplicate.
- Import of an existing `routing.yaml`, credentials file and state file.

By hand, before each phase ships:

- A real Google Workspace mailbox with an app password, on macOS and on Linux, the browser on another computer of the
  network.
- A real Fastmail or Zoho mailbox (another provider).
- A headless host managed from another host's page.

The tests never start or stop tmux.

---

## 9. Rollout

**Phase 1: one mailbox, password form.** The page, the supervisor, install and update, one mailbox per host, the
password form, Receive Off/Trial/Live, Send Off/On, the rules of 1.4 to 1.6, status, the change log, the Doctor
check, import. Behind no flag: the page does nothing until the person connects a mailbox.

**Phase 2: Sign in with Google and Microsoft.** OAuth 2.0, XOAUTH2 for IMAP and SMTP. Needs gateway item G1. More than
one mailbox per host.

**Phase 3: hosted elsewhere.** The gateway settings API (2.8), the approval card (1.8), "Move to host".

### 9.1 Sign in with Google and Microsoft: the limits

- **Google.** Reading mail over IMAP needs the scope `https://mail.google.com/`, which Google calls *restricted*. An
  app that any Google user can use must pass Google's verification and a yearly independent security assessment
  (CASA). That takes weeks and costs money every year. Without it, an app in "testing" status works for at most 100
  named test users, and their sign-in expires after 7 days, which is no use for a mailbox that must stay connected.
  A Google Workspace admin can make an **internal** app in the company's own Google Cloud project: then only the
  company's users can use it, and no verification is needed. Personal `gmail.com` accounts cannot use an internal app.
- **Google redirect.** Google sends the person back to the app after sign-in. For an installed app, it allows only
  `http://127.0.0.1` / `localhost` or an HTTPS address it can verify, not `http://192.168.1.20:23000`. So when the
  browser is not on the AI Maestro computer, the redirect page will not load. The page then asks the person to copy
  the address from the browser's address bar and paste it in (the code is in it). This works, but it is one extra
  step. Google has no device-code sign-in for mail scopes.
- **Microsoft.** IMAP and SMTP need `IMAP.AccessAsUser.All` and `SMTP.Send`. Microsoft supports the device code flow
  ("go to microsoft.com/devicelogin and type ABCD-1234"), so no redirect address is needed and it works from any
  browser. A tenant admin may have to consent once for the organization, and SMTP AUTH must be on for the mailbox
  (it is off by default in many tenants; the page says how to turn it on). An app that many organizations use should
  have Microsoft publisher verification; there is no paid security assessment.
- **Who owns the app (the OAuth client id).** This is open (Q1). The options:

| Option | For the person | For the project |
|---|---|---|
| A. Each person brings their own client (a Google Cloud project, internal; an Entra app registration) | A guided 10-minute setup in the provider's web console, with the values pasted into the page. No terminal. Works for Workspace and Microsoft 365, not for personal Gmail. | Nothing to maintain. |
| B. One shared client of the project, built into AI Maestro | One click. | Google verification plus a yearly CASA assessment; the project is the name on the consent screen for every user; a client secret in an open-source app is public (allowed for installed apps with PKCE, but Google may still review it). |
| C. Shared for Microsoft, bring-your-own for Google until verified | One click for Microsoft; the guided setup for Google; the password form for both and for personal Gmail. | Microsoft publisher verification only. |

  The recommendation is **C**. The password form stays for everyone, in every phase.
- **Tokens.** The refresh token goes to the vault. The gateway gets it at start and renews the short-lived access
  token itself (G1). If the provider revokes it, the mailbox shows "Sign in again" and a button.

---

## 10. Effort

For one engineer who knows the codebase, with tests. Agent-assisted work is faster on the code, not on the provider
consoles or the real-mailbox checks.

| Part | Days |
|---|---|
| Supervisor in `server.mjs`: spawn, backoff, memory watch, logs, shutdown | 3 |
| Install and update: pinned tarball, hash, `npm ci`, rollback, offline file | 3 |
| Settings model and the writer to `routing.yaml` / `gateway.env` / secrets, with validation | 4 |
| Off/Trial/Live and Send, with the cut-over retries | 2 |
| Services, Next.js routes, headless routes | 2 |
| The page: mailbox card, address table, rules panels, connect form, check result, status, i18n and Spanish | 6 |
| Status mapping, Doctor check, trial counts | 2 |
| Change log | 1 |
| Import (section 7) | 2 |
| Tests and two real-mailbox runs | 4 |
| **Phase 1 in AI Maestro** | **about 29 days (6 weeks)** |
| Gateway items G2 to G6 (section 11) | 5 |
| **Phase 2** (OAuth in the page 6, G1 in the gateway 5, provider docs and real runs 3) | **14 days**, plus Google's review time if option B |
| **Phase 3** (settings API, approval card, Move to host) | **8 days**, plus the platform side |

The biggest risk to the estimate is the real-world mailbox variety: providers that differ in how they show
authentication results, aliases and Sent folders. The phase 1 test with two real providers is there to find it early.

---

## 11. Work in the gateway repository

The page needs these changes in 23blocks-OS/aimaestro-gateways. Each is small. They follow that repository's own
process (and its security review).

| Id | Change | Why | Phase |
|---|---|---|---|
| G0 | Publish a release tag for the email gateway (the last tag is v0.1.6; 0.2.17 is on `main` only), and move `tsx` from devDependencies to dependencies (`npm start` uses it), or ship a built `dist/` | AI Maestro installs a pinned, hashed release with `npm ci --omit=dev` | 1 |
| G1 | XOAUTH2 for IMAP (`imapflow` `accessToken`) and SMTP (`nodemailer` OAuth2), with the refresh in the gateway (the gateway's own F001 item 2) | Sign in with Google and Microsoft | 2 |
| G2 | Read the credentials from an inherited pipe (for example `CREDENTIALS_FD=3`) as well as from a file | No secrets file on disk, even for seconds | 1 |
| G3 | Export the routing validator (`parseRouting`) as a function AI Maestro can call, and a `--check-config` command | AI Maestro never writes a file the gateway refuses | 1 |
| G4 | A reload of the whole `routing.yaml` (`POST /api/config/reload`), including the `imap` section, without a restart | A switch on the page takes effect in a second | 1 (restart works without it) |
| G5 | A per-address send mode (`send_as.<addr>.mode: off/shadow/live`), independent of `live_aliases` | Send Trial per address, and Send without Receive Live | 2 |
| G6 | Trial counts per alias in `/health` (last 24 hours, numbers only), and a `POST /api/mailbox-check` that signs in and returns folders, the special-use spam folder, the authserv-ids seen and the own-domain addresses with counts from the last N headers | The check of 1.2 and the trial counts of 1.3 without parsing logs | 1 |
| G7 | (later) A per-address "ignore" so Off writes no log line at all | Off is quieter than Trial | later |

---

## 12. Open questions for the operator

Each has a recommended answer.

1. **Who owns the OAuth app?** (9.1) **Recommended: C.** A shared app for Microsoft, bring-your-own (guided) for
   Google until we decide to pay for Google's verification. The password form stays for everyone.
2. **Install the gateway on first Connect, or ship it inside AI Maestro (a submodule, built by
   `update-aimaestro.sh`)?** **Recommended: install on first Connect** from a pinned, hashed release. A person who never
   uses email does not carry it, and the page can update it on its own.
3. **Updates: by a button, or automatic with each AI Maestro release?** **Recommended: a button** with a rollback, so
   a person sees when the service that reads their mail changes.
4. **One gateway per host, any number of mailboxes?** **Recommended: yes.** One host is one organization. Phase 1
   allows one mailbox; phase 2 lifts that.
5. **When an address gets an agent, also add the address to the agent's own email addresses (3.4)?**
   **Recommended: yes**, so the agent's profile and the email index agree with the page, and the uniqueness check
   catches clashes.
6. **Hosted elsewhere: does the platform implement the small settings API (2.8), or stay read-only and show
   status only?** **Recommended: status only in phase 3a** (no platform work), the settings API in phase 3b when a
   platform asks for it.
7. **Mandrill on the page?** **Recommended: no.** Mandrill needs DNS changes and a paid account; it stays a file
   setup for those who have it today. The page is for "my mailbox".
8. **Can the person turn an address Live with no Trial first?** **Recommended: yes**, with the confirm dialog. Trial
   is offered first and shown as the default, but not forced.
