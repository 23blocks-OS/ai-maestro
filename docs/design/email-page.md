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

The defaults and guards below come from field experience: an install running one shared mailbox with 18 aliases and
7 agents since October, a transactional service on a subdomain, and a separate mailbox on an outreach subdomain.

## Which setup fits

The page is built for the first row. The others are said in one line on the page, so a person does not force the
wrong setup into it.

| The need | The setup |
|---|---|
| Agents write with people for one company, at human volume (tens of mails a day) | **The default: one shared mailbox with aliases.** One paid mailbox (one Google Workspace seat, for example) holds up to about 30 aliases. Each alias is one agent (`sales@`, `support@`, `quotes@`). This is what the page sets up. |
| A person must also read or write that address | Not the shared mailbox (a person and the poller fight over it, 6). Use a group with the agent's alias as a member, or a separate real user. |
| The address's reputation must be separate (cold outreach) | Its own subdomain (`hello.acme.example`) and its own mailbox user. Never the company's main domain, never a transactional service. A guide is follow-up work (9.2). |
| The agent needs its own sign-in identity (its own calendar, its own drive) | Its own mailbox user. |
| Its mail must be walled off (legal, HR) | Its own mailbox user. |
| Software writes the mail and nobody answers it (notifications, receipts, form confirmations, alerts, reports), or the volume is past one mailbox user's limits (Google: 2,000 mails a day, 10,000 recipients a day), or each message needs its own bounce and complaint events | A **transactional service** (for example Mandrill) for sending, always on a subdomain (`notify.acme.example`). It is not for conversations: it keeps no copy in Sent, threads only when the sender sets `In-Reply-To` and `References`, and replies come back by another path. It is never for cold outreach. Phase 1 keeps it off the page (a file setup, Q7). |
| An agent only **receives** and reacts, and never holds a conversation (form submissions, a catch-all, monitoring alerts, an intake address such as `invoices@`) | A **receive-only address by inbound webhook**: the transactional service's inbound route on a subdomain (`in.acme.example`) posts each mail to the gateway. No mailbox, no seat, no password, no IMAP polling, no provider download limit. Each new address is free. It needs the subdomain's MX record, an account at the service, and a webhook address the internet can reach (2.10). A later phase on the page (9, phase 2b); today a file setup. |

## Contents

0. Which setup fits (above)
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

  Nothing reads your mail until you turn an address on. Every address starts in
  Trial: Trial shows what would arrive, and delivers nothing.

  This mailbox is for your agents. If a person must read an address, use a group
  or a separate account.
```

Everything the page turns on or off by itself is in 1.10.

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
- For Google the page shows a short help: turn on 2-Step Verification, then make an app password. Google offers app
  passwords only with 2-Step Verification on, and many Workspace admins turn app passwords off. When that is the case,
  the page says so in plain words and points to phase 2 (Sign in with Google), which does not need them.
- Microsoft mailboxes (Microsoft 365 and Outlook.com) do not accept passwords for IMAP any more. When the domain's MX
  is Microsoft's, the page says: "Microsoft mailboxes need Sign in with Microsoft" and does not offer the form. This is
  honest, and it saves the person a failed try.

When the person clicks **Connect**:

1. The page sends the password to AI Maestro once. AI Maestro puts it in the vault at once. The page clears the field.
2. AI Maestro installs the email gateway if it is not installed yet (a progress line: "Installing the email
   service… 40 s").
3. AI Maestro checks the mailbox with a one-shot command of the gateway (`--check-mailbox`, section 11, G6): it
   signs in, reads the folder list and the last 200 message headers (never a body), and signs out. It changes
   nothing in the mailbox. The check does not need the gateway service to run (the service cannot start until a
   mailbox is fully set up).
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
own domain. The page shows addresses and counts, never subjects or senders. The check also tells whether mail
between two of the company's own addresses carries the provider's authentication result; "Senders you trust fully"
(1.5) is offered only when it does (otherwise the gateway would set the team's own mail aside as forged). In the
field install these three headers found all 18 aliases. The person can add an address by hand (an alias that got no
mail yet). Mail that reaches an alias only by Bcc carries none of the three headers for it, so it shows no alias and
always goes to "All other mail"; the page says so under the list.

If something fails, the page says what to do, for example: "Google refused the password. Make a new app password
and paste it here. (Your normal Google password does not work here.)" Section 6 has the full list.

### 1.3 The mailbox page

After Continue, and on every later visit:

```
Settings › Email                                                     Host: [ this computer ▾ ]

  desk@acme.example                                      ● Connected · checked 2 min ago
  Gmail · Inbox · mail waiting: 0                       [ Check now ]  [ Change password ]  [ Disconnect ]
  Today: 34 of 2,000 sends · 120 MB of 2,500 MB read · AI Maestro uses 1 of 15 connections

  Address                  Agent                   Receive               Send        Trial, last 24 h
  ───────────────────────────────────────────────────────────────────────────────────────────────────
  sales@acme.example       [ acme-sales ▾ ]        ( Off | Trial | Live )  ( Off | On )   9 would arrive
  quotes@acme.example      [ acme-quotes ▾ ]       ( Off | Trial | Live )  ( Off | On )   1 would arrive
  support@acme.example     [ acme-support ▾ ] ⚡    ( Off | Trial | Live )  ( Off | On )   —  (Live)
  desk@acme.example        [ acme-desk ▾ ]         ( Off | Trial | Live )  ( Off | On )   22 would arrive
  All other mail           [ acme-desk ▾ ]         ( Off | Trial | Live )                 3 would arrive
       (mail to an address not listed above, and mail that reached you only by Bcc)
  [ + Add an address ]

  ⚡ = urgent. Click an address for its rules.
  Your agents can write only to @acme.example.  [ Let them write to anyone ]

  This mailbox is for your agents. If a person must read an address, use a group or a separate account.
  Notifications and forms at volume: use a transactional service on a subdomain (file setup).
  Addresses that only receive (forms, alerts, intake): an inbound webhook on a subdomain (coming later).
  Cold outreach: not from this mailbox. Use its own subdomain and mailbox (guide).

  ▸ Rules for the whole mailbox
  ▸ Who may receive mail from your agents
  ▸ Advanced
  ▸ Recent changes (who changed what, and when)

  [ + Connect another mailbox ]   (Advanced)
```

**The limits line** shows the provider's daily limits and how much of them is used, so a person sees a limit coming
before the provider stops the mailbox. For Google: 2,000 sends a day per mailbox user, 10,000 recipients a day, 2,500
MB of IMAP download a day, and 15 IMAP connections at once (the page counts only its own; a person's mail clients
use the rest). The page warns at 80 % of each daily limit. For other providers the
page shows the counts without a limit, unless the built-in provider list knows it. Section 2.9 has the connection
budget.

**The agent dropdown** lists every agent the person can pick: agents on this host, agents on the other hosts of
this AI Maestro network, and remote agents (in their own machine). Each shows its host in grey, for example
`acme-sales · office-mac`. In phase 1 an agent on another host gets the mail text, but not the attachments (they stay
on the gateway's host); the dropdown says so next to such agents. See section 5.

**Receive** has three positions:

| Position | What happens to mail sent to this address |
|---|---|
| Off | The agent gets nothing. The mail stays in the mailbox as before. |
| Trial | The agent gets nothing. The page counts what would have arrived ("9 would arrive"), per address, with no subjects and no bodies. |
| Live | The agent gets each new mail as a message. Mail that came before the switch is not delivered. |

When the person moves an address to Live, the page asks once: "From now on, new mail to sales@acme.example goes to
acme-sales. Mail that is already in the mailbox is not sent. Turn on?" Then the row shows "Going live at the next
check (within 5 minutes)", and "Live since 14:32" when the gateway took it. There is nothing else to do. Section 2.6
says how the cut-over works underneath.

**Send** is Off or On, and Off for every address at first. On means the agent can send mail with this address as
the sender. It is available only when Receive is Live (the gateway ties the two together today; see section 11 item
G5). Until gateway item G9 is in, Send works only with providers that offer SMTP on port 465 (Google, Yahoo,
Fastmail, Zoho); for others (for example iCloud) the switch is greyed with the reason.

**Send turns on only after a test passes.** When the person clicks On, the page sends one test mail from the address
to the mailbox itself, reads the `From` that arrived, and looks for the copy in Sent (G6 c). The row shows "Testing…".

```
  sales@acme.example  Send test
    ✗ The mail arrived from desk@acme.example, not from sales@acme.example.
      In Gmail, open Settings → Accounts → Send mail as, add sales@acme.example,
      and leave "Treat as an alias" checked. Then test again.        [ Test again ]

    ✓ Arrived from "Ana from Acme" <sales@acme.example> · copy in Sent      Send is on
```

The switch stays Off until the arrived `From` is the address. This is a block, not a reminder: Gmail rewrites the
`From` of every mail to the mailbox's main address until the alias is in "Send mail as". In the field install, 17 of
17 test mails came out rewritten before that step, and 17 of 17 came out clean after it. "Copy in Sent" is the proof
that the person and the agent will find the mail in Sent later (2.6). A failed Sent copy does not block Send; it
shows "no copy in Sent" with the reason.

**Mail to an address that is not in the list** goes to the row "All other mail". It has its own agent and switch,
and it is Off at first, so a person sees what the addresses bring before a catch-all agent gets everything else.

### 1.4 The rules of one address

Click an address to open its rules. Each control is a plain sentence.

```
  sales@acme.example → acme-sales

  Sender name     [ Ana from Acme          ]
  [x] Sign each mail as an AI team member:  "Ana · AI team member, Acme"
  [ ] Also send a copy to    [ acme-manager ▾ ] [ + ]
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

**Sender name and disclosure.** The page fills the sender name as "<the agent's first name> from <the
organization's name>" and turns the signature on: one line that says the writer is an AI team member. People who get
the mail know who wrote it, without a paragraph of fine print. The gateway adds both to every mail from the address
(G13), so an agent cannot leave them out. The person can change the name and turn the signature off; turning it off
asks once ("People who get these mails will not be told an AI wrote them. Turn off?") and goes in the change log.

**One address, one sender.** The address's agent is its only sender at first. Adding a second agent under "Agents
that may send as this address" shows a warning: "Two agents writing as sales@acme.example means two voices in one
thread. To keep another agent informed, use Also send a copy." The person can still add it. Copies are off at first;
"Also send a copy" is how a second agent follows an address without writing as it.

### 1.5 Rules for the whole mailbox

```
  Senders you trust fully (your own team)       [ @acme.example ] [ + ]   (only offered when the check allows it, 1.2)
  Keep the whole text of mail from              [ forms@acme.example ] [ + ]
  Spam folder                                   ( Ignore | [Count only] | Deliver )
  Tell these agents about bounces               [ acme-ops ▾ ]
  Tell these agents about spam complaints       [ acme-ops ▾ ]
  Pause these agents (their mail waits)         [ acme-away ▾ ]
  Daily mail report at [ 07:30 ] to             [ acme-ops ▾ ]
  Weekly sent report on [ Mon ] at [ 08:00 ] to [ acme-ops ▾ ]
  Business hours  [ Mon–Fri ] [ 08:00 ]–[ 18:00 ]  Time zone [ America/New_York ▾ ]
```

**Spam folder** is "Count only" at first: the page shows how many mails land there per address, and delivers none.
Real customers do land in spam (the field install saw it), so "Ignore" would hide them; "Deliver" would send every
spam mail to an agent. With the count in view, the person decides.

"Pause these agents" is the gateway's hold list: the agent gets nothing now, and when it leaves the list it gets the
mail it missed. The gateway keeps at most 5,000 waiting mails per paused agent; the page shows the count and warns
at 4,000.

### 1.6 Who may receive mail from your agents

```
  ( Anyone )  ( [Only these:] )  [ @acme.example ] [ + ]
```

This is the gateway's `allowed_recipients`. It applies to every address and every agent of this host's gateway.

**At first it is "Only these: @<the mailbox's own domain>".** Agents can write to the team, and to nobody outside,
until the person chooses Anyone (or adds a partner's domain). A first-time user wants this safety without knowing to
ask for it: a new agent's first mails go to colleagues, who can tell the person if something is wrong, not to
customers. The mailbox page shows the limit in one line with the button "Let them write to anyone" (1.3); choosing
Anyone asks once (4.1). A mail to someone outside the list is refused by the gateway and the agent is told why
(`[EMAIL-FAILED]`).

### 1.7 Advanced

Collapsed. For the few who need it: the size caps, the number of retries before a mail is set aside, extra folders,
the check interval of the spam folder, the daily send cap (2.9), and a **Download settings** button (the generated
`routing.yaml`, without secrets) for support.

### 1.8 Registration

On the managed path (this host runs the gateway) there is no approval step: the person clicked Connect, and that
click is the approval. AI Maestro registers the gateway's identity itself and approves it in the same step (section
2.5). If this AI Maestro has no organization name yet (setup was never finished), the Connect form asks for it first,
in one field.

When the gateway runs somewhere else (section 2.8) and registers on this AI Maestro, a card shows at the top of the
Email page, with the same row and buttons as Settings → Registrations (the component is reused):

```
  A mail gateway asks to join: email-gateway@acme   from 10.0.0.42   2 min ago
                                                        [ Approve ]  [ Reject ]
```

### 1.9 Recent changes

A list of the last 50 changes: time, what changed in words ("sales@acme.example: Trial → Live"), and the address of
the browser that made it. Never a password or a mail. See section 4.

### 1.10 What is set at first, and what is in Advanced

A person who accepts every default gets the setup that worked in the field: one shared mailbox, one agent per
address, nothing sent outside the company until they say so.

| Setting | At first | Why |
|---|---|---|
| Mailboxes | One | The shared mailbox with aliases ("Which setup fits"). |
| How to connect | The app-password form | Works on day one; Sign in with Google and Microsoft is phase 2. |
| Receive, every address | Trial | The person sees what would arrive before an agent gets it. |
| "All other mail" | Off | No catch-all agent before the person has seen the addresses. |
| Agents per address | One, the owner; no copies | One voice per address. |
| Send, every address | Off, and On only after the From test passes (1.3) | Gmail rewrites the From until the alias is set up. |
| Who may receive mail | Only these: @<own domain> (1.6) | First mails go to colleagues, not customers. |
| Sender name | "<First name> from <Company>" | People know who wrote. |
| AI disclosure signature | On (1.4) | People know an AI wrote. |
| Spam folder | Count only (1.5) | Real customers land there; the person decides with the count in view. |

**In Advanced** (or behind a "More" link of their section): sender rules, urgent addresses and the watchdog, business
hours, copies to other agents, groups ("Check this address every"), a second agent that may send as an address, more
than one mailbox (phase 2), the outreach-subdomain guide (9.2), the transactional service by file (Q7), and
receive-only addresses by inbound webhook (phase 2b, 2.10).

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

- Arguments: `--max-old-space-size=192 <gateway bundle>.mjs` (the gateway's own memory ceiling: 256 MB resident,
  192 MB heap). Settings and secrets go in the child's environment and an inherited pipe (2.4), not in files the
  gateway reads (it reads only a `.env` beside its own code, which AI Maestro does not write).
- When it runs: only while at least one mailbox is connected. The gateway refuses to start with no valid mailbox and
  no Mandrill setup, so Disconnect of the last mailbox stops the child. AI Maestro also checks the resident size every minute and restarts the gateway above
  320 MB, with a log line.
- Working folder: `~/.aimaestro/email-gateway/` (mode 0700), with `app/<version>/` (the code), `state/` (the
  gateway's `STATE_DIR`), `attachments/` and `routing.yaml` (no secrets).
- Port: a free port on `127.0.0.1`, chosen at start. The gateway binds only to loopback. Its admin API needs
  `ADMIN_TOKEN`; AI Maestro makes a random token, keeps it in the vault and passes it in the child's environment.
- Logs: the child's output goes to `~/.aimaestro/email-gateway/logs/gateway.log`, capped at 10 MB with one old copy
  (B013 rule). The gateway already keeps subjects, bodies and outside addresses out of its logs.
- Supervision: if the child exits, AI Maestro starts it again after 5 s, then 30 s, then 2 min, then every 5 min.
  After 5 exits in 10 minutes the page shows "The email service keeps stopping" with the last log lines (already
  free of mail content) and a **Restart** button.
- Shutdown: on server stop, AI Maestro sends SIGTERM and waits up to 10 s.
- Node version: the gateway needs Node 22.23.4 or later (or 24.22.1 or later); AI Maestro allows any Node 22. If
  AI Maestro's Node is older, the page says which version to install and does not start the gateway. That is a step
  outside the page; the AI Maestro installers should require the same minimum so a fresh install never meets it
  (open question Q9).

**One gateway per host**, not per company. One AI Maestro host is one organization (one AMP tenant), and one gateway
holds any number of mailboxes. A person who wants two companies runs two AI Maestro installs, as today.

### 2.2 Install and update

- The gateway repository publishes each email-gateway release as **one self-contained file**: the code and its
  dependencies bundled into one `.mjs` file (no `tsx`, no `node_modules`), plus its built admin UI (section 11, G0).
  GitHub's automatic source tarballs are not used: their bytes, and so their hash, are not promised to stay the same.
- AI Maestro pins one release in code: its tag and the SHA-256 of the file (`lib/email-gateway-release.json`).
- **Install** (first Connect): download the file over HTTPS, check the SHA-256, put it in `app/<version>/`. No `npm`,
  no build, no shell, so the same step works on Windows, on a desktop install with a bundled Node, and offline. If the
  hash does not match, nothing is kept and the page says so.
- **Update**: when an AI Maestro release pins a newer gateway version, the page shows "An update for the email
  service is ready" and an **Update** button. Update installs the new version beside the old one, stops the old
  child, starts the new one, and checks `/health`. If the new one does not answer healthy within 2 minutes, AI
  Maestro starts the old version again and says so. The state folder is shared and the gateway keeps its format.
  Updates do not happen on their own, because a person should see the switch.
- Offline hosts: the page shows the download address and the expected hash, and an **Install from file** button.
  The uploaded file must have the same pinned hash.
- An update that changes the gateway's state format is marked in the release; for such an update the page does not
  offer the automatic rollback, and says so before the person clicks.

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

AI Maestro keeps the page's settings in `~/.aimaestro/email/settings.json` (no secrets). From it, it makes the
gateway's three inputs:

1. `routing.yaml`: written with the `yaml` library from a typed object (never string building), then checked with
   the gateway's own validator before it is used (section 11, G3). A file the gateway would refuse is never
   written; the page shows the reason next to the control that caused it.
2. The child's environment (section 3.2): modes, paths, the AMP URL and identity names,
   `OUTBOUND_SOURCE=amp-pending`, the admin token and the gateway's AMP API key (`AMP_API_KEY`). No file.
3. The mailbox passwords: read from the vault and given to the child at start, never written to `routing.yaml`.
   Today the gateway reads them only from a credentials file. Until gateway item G2 (read the credentials from an
   inherited pipe) is in, AI Maestro writes that file at mode 0600 in a 0700 folder just before the start and
   deletes it as soon as the gateway answers `/health` (it reads the file once, at start).

**Applying a change.** The gateway already reloads the whole `routing.yaml`, the `imap` section included, and its
mail loop reads the new settings at the next check. Its only trigger today is `PATCH /api/config/routing`, which is
refused when `SETTINGS_READ_ONLY=true`. G4 adds a reload trigger that is allowed in read-only mode. With it, a switch
or a rule change takes effect at the next check, with no restart. A new mailbox or a new password still needs a
restart (credentials are read only at start). A restart takes a few seconds; the gateway keeps its place in each
folder, and a mail in progress is at worst delivered twice (it de-duplicates by Message-ID), never lost. Until G4,
every change restarts the gateway.

### 2.5 The gateway's identity on this AI Maestro

On the managed path AI Maestro registers the gateway in-process, with the same `registerAgent` function that
`POST /api/v1/register` runs, as `kind: 'assistant'`, as it already does for remote agents
(`docs/design/remote-agent-delivery.md`, "Its AMP identity").

- Name: `email-gateway-<host id>`. Agent names are unique across all hosts of the network, so each host's gateway
  needs its own name.
- Approval: when this host requires approval for registrations, `registerAgent` marks the new record pending (its key
  can neither send nor receive). AI Maestro approves it at once in the same service call (`approveRegistration`).
- No organization yet: `registerAgent` refuses with `organization_not_set`. The Connect form asks for the
  organization name first (1.8). The gateway's signing key is made by AI Maestro, stored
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
| Live | An entry in `live_aliases` with a `from_uid` at the folder's next free UID. |

**Going Live** (what the person no longer does by hand):

1. AI Maestro asks the mailbox for the folder's next free UID (IMAP `STATUS UIDNEXT`, through the gateway's
   one-shot check, G6) and sets `from_uid` to it. `/health` is not used for this: its numbers are as of the last
   check, and mail that came since would be delivered.
2. It writes the entry and reloads (or restarts) the gateway.
3. The gateway takes or refuses the entry only when that address's group next checks the folder (up to 5 or 30
   minutes, or the next business-hours window). Until then the row says "Going live at the next check". AI Maestro
   reads the result per entry from the gateway's token-protected stats (`liveAccepted` / `liveRefused`, G6); it is
   not in `/health`.
4. If the entry was refused (the gateway's place had already passed `from_uid`, for example after a restart in
   between), AI Maestro takes a new UIDNEXT and tries again, up to 3 times, then shows the error.
5. Taken: the page shows "Live since 14:32". Mail that came before `from_uid` stays Trial, as for any mail before
   the switch.

There is no "old reader" to stop on a fresh install. For an install that moves from another reader (section 7), the
page shows the UID where the old reader must stop and waits for the person to confirm.

**Going back** (Live → Trial or Off): AI Maestro sets `until_uid` on the entry to the current highest UID, and
removes the entry once the cursor has passed it.

**First connect**: the first start on a mailbox with no state sets the place to the newest mail, so nothing old is
announced. No address is Live at that moment, so the gateway's "first run" guard (`MAIL_ALLOW_FIRST_RUN`) is never
needed.

**A server change** (another IMAP host for the same mailbox) resets the gateway's place, and the gateway then refuses
every Live entry of that mailbox. The page treats it as a new connection: every address goes back to Trial, with a
note, and the person turns them Live again.

**"All other mail"** is the `default: true` group and the `live_aliases` entry `alias: default`.

**Send On** writes a `send_as` entry for the address (its mailbox, its agents, its sender name and signature, G13)
and the mailbox's `smtp` server, but only after the From test of 1.3 passed. The test is the gateway's one-shot
command (G6 c): send one mail from the alias to the mailbox, find it in the inbox by its Message-ID, return its
`From`, and look for it in the `\Sent` folder. The gateway sends only with implicit TLS (port 465) today; STARTTLS on
port 587 is G9. `MAIL_SMTP_MODE` is `live` when at least one address has Send on, and `off` otherwise.

**Threads.** A reply stays in the person's thread when it keeps the subject ("Re: …") and carries `In-Reply-To` and
`References`. The gateway (0.2.17) gives the agent the mail's `messageId` and `inReplyTo`, sets `In-Reply-To` on the
reply from the agent's `inReplyTo`, and sets `References` to that same one id. Gmail and most clients thread on that,
and the field install's threads held. But `References` should carry the whole chain (the parent's `References` plus
its Message-ID); with only one id a long thread can split in some clients. G11 fixes it in the gateway, so no agent
has to build the chain. The subject is the agent's: the email instructions the agent gets must tell it to keep "Re: <subject>".

**The copy in Sent.** Gmail saves every mail sent through its SMTP server to Sent. Most other providers do not, so
the person and the agent would not find what the agent wrote. G12: after each send, the gateway looks for the
Message-ID in the `\Sent` folder and, only when it is missing, appends the copy over IMAP. This is the gateway's
only write to the mailbox (4.1). The From test shows "copy in Sent" as the proof.

### 2.7 Status in plain words

The page reads the gateway's `/health` (through AI Maestro, which keeps the admin token) every 30 s while it is open,
and once a minute in the background for the Settings badge and for the Doctor.

The page maps the mailbox's error **codes** (`errors[].code` in the `/health` `mail` object) and the `reasons` of
the healthy rule, not only the `state`,
because one state can have several causes (for example `login-backoff` is used for a refused password and for a
network outage).

| `/health` says | The page says |
|---|---|
| state `ok`, `lastLoginOkAt` recent | Connected · checked 2 min ago |
| `pendingUids` > 0 | Mail waiting: 3 |
| `login-refused` | "Your provider refused the password 3 times. We stopped for an hour so the account is not locked. [Change password]" |
| `network-error` | "Cannot reach imap.example.com. We try again in a few minutes." |
| reason `poll-stale` or `login-stale` | "No check for 20 minutes." + the last error |
| reason or alarm `cursor-stuck` | "Mail waits and does not move." + [Restart] |
| `config-error at <path>` | The control that matches `<path>`, in red, with what to change |
| state `stopped`, code `first-run-refused` (the state folder was lost while addresses were Live) | "The email service lost its place. [Start from now] skips mail that came while it was stopped." This sets `MAIL_ALLOW_FIRST_RUN` for one start, with the person's click. |
| `state-error` (the state file and its backup cannot be read) | "The email service's records are damaged. [Start from now] keeps a copy and starts fresh." AI Maestro moves the two files aside (they are not deleted), then starts once as above. |
| `deadLettersOpen` > 0 | "2 mails could not be delivered after 5 tries. They are still in your mailbox." |
| `heldOpen` > 0 | "14 mails wait for paused agents." |
| outbound `retryBacklog` > 0 | "2 mails are waiting to be sent; your provider is slow to answer." |

`/health` needs no token and by design never names an address. Trial counts per address (the gateway already counts
them in its state, as `not-live:<alias>`) and quarantine counts are read from the gateway's token-protected
`/api/stats` (G6), never from its logs.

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

### 2.9 Provider limits and the connection budget

Google's limits per mailbox user (other providers have their own; the built-in provider list carries the known
ones):

| Limit | Google | What uses it |
|---|---|---|
| IMAP connections at once | 15 | The gateway's poll, the one-shot check and test, and every mail client a person has open on the account |
| IMAP download a day | 2,500 MB | The gateway's body reads (headers are small) |
| Sends a day | 2,000 mails, 10,000 recipients | Every agent's mail through SMTP |

**Connections.** The gateway opens one TLS connection per mailbox per check run and reads every due group in it, one
after another, then logs out (0.2.17). AI Maestro's budget is at most 3 at once: that poll, one one-shot command
(the check, "Check now" or the From test; AI Maestro runs one at a time per mailbox and queues the rest), and in
phase 2 one IDLE connection if it comes. That leaves 12 for people's mail clients and other tools. Past the limit
Google refuses new logins, which looks like a wrong password; the page tells the two apart by the error text and
says "Too many programs are connected to this mailbox."

**Download.** Body reads are capped per mail (the gateway's size caps), and spam is Count only at first (headers
only). The page shows the day's bytes from the gateway's stats (G14) and warns at 80 %.

**Sends.** The gateway keeps a ledger of every send. G14 adds a daily cap per mailbox (at first 1,800 for Google, so
the mailbox never meets Google's own stop, which blocks the person's mail too) and the day's count in `/api/stats`.
A send past the cap is refused with `[EMAIL-FAILED]` and the reason; the page shows the count and warns at 80 %.
Volume past this is the transactional service's job ("Which setup fits").

### 2.10 Receive-only addresses by inbound webhook (phase 2b)

An agent that only reacts (forms, a catch-all, alerts, `invoices@`) does not need a mailbox. A transactional
service's inbound route can post each mail to the gateway: no seat, no password, no polling, no download limit.

**What the gateway already has (0.2.17):** `POST /inbound` takes Mandrill's inbound events, checks Mandrill's
signature (HMAC-SHA1 over the webhook URL and the posted fields, per-tenant `webhook_keys`; no key, no signature or a
wrong one is refused), skips a retried event by its `_id` (kept 24 hours), reads Mandrill's SPF, DKIM, DMARC and
spam score, and delivers through the same path, routes and content checks as IMAP mail. So routing, trust and
delivery need no new work. What does not fit the page yet:

- The URL the signature covers is built as `https://email.<tenant>.<EMAIL_BASE_DOMAIN>/inbound`, and the tenant is
  read from the request's host name. Behind a tunnel or a relay the URL is different. G15: a configured webhook URL
  per tenant.
- A `mandrill` section must carry the API key, which is for sending. A receive-only setup needs only the webhook key.
  G15 lets the API key be left out (no Mandrill sends then).
- Every routed webhook mail is delivered; there is no Trial or Off for webhook addresses (`live_aliases` is IMAP
  only). G15 adds them, so the page's switches mean the same for both kinds of address.

**What the person must do outside the page:** an account at the service, a subdomain (`in.acme.example`) with the
service's MX records (the page shows the exact records and checks them by DNS), and the inbound route pointing at
the webhook URL (the page can make it through the service's API with a key the person pastes once, into the vault).

**How the webhook reaches the host.** AI Maestro binds the local network; the service posts from the internet. Two
ways:

| Way | Good | Bad |
|---|---|---|
| A. A tunnel to this host (for example Cloudflare Tunnel or Tailscale Funnel) that exposes **only** one path, which AI Maestro passes to the gateway's `/inbound` unchanged (body and signature header). That path is exempt from the F058 token: the signature is its guard. | No third party holds the mail. Works today with the gateway's own check. | The host takes posts from the internet on that one path. The person sets up the tunnel (a guided step, the tunnel tool's own login). Mail sent while the host is down waits only as long as the service retries. |
| B. A small hosted relay that takes the post, checks the signature, keeps the mail, and lets the host fetch it (the host only calls out). | Nothing on the host is reachable from the internet. Mail waits while the host is down. | Someone runs the relay, and it holds mail. A new service to build and secure. |

**Recommendation:** a named later phase, **2b**, not phase 1. Phase 1 is "my mailbox" with nothing reachable from
the internet; this adds DNS, an account at the service and an exposed path. Start with way A, as an Advanced option
"Receive-only address", one card per subdomain: the MX check, the tunnel check (the page posts a signed test event
to the public URL and sees it arrive), and the same address table with Receive Off/Trial/Live and no Send column.
Way A or B is open (12, Q11). Sending stays as "Which setup fits" says: the service is never for conversations and
never for cold outreach.

---

## 3. Settings the page writes (field by field)

From the gateway's schema (`src/mail-config.ts`, `src/config.ts`, the README and
`docs/IMAP-SMTP-TIMERS-SPEC.md` 3.9), version 0.2.17.

### 3.1 `routing.yaml`

| Field | Control on the page | Notes |
|---|---|---|
| `routes.<addr>.agent` | Agent dropdown of the address | The bare agent name (the gateway accepts only `^[a-zA-Z0-9_-]+$` and builds the address `<name>@<tenant>.aimaestro.local` itself). Agents on other hosts still resolve: names are unique across the network and AI Maestro forwards by name (section 5). |
| `routes.<addr>.agents` | "Also send a copy to" | With copies, the page writes only `agents: [owner, copy, ...]` and no `agent` (the gateway refuses a route with both). The first agent owns the address. |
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
| `.credential` | Not shown | Same as the mailbox name; the value is in the vault (3.3). |
| `.authserv_id` | Not shown, filled by the check | Required by the gateway today: a mailbox without it does not start. The check reads the `Authentication-Results` server name from recent mail (`mx.google.com` for Google). More than one: the page asks the person to pick, in plain words ("Which server checks your incoming mail?"). None (common on small and self-hosted providers): needs gateway item G8 (no `authserv_id` means every sender is outside and sender rules are off). G8 is in phase 1, or "any provider" is not true. |
| `.folder` | Advanced | Default `INBOX`. |
| `.spam` | "Spam folder" (1.5) | `folder: auto`, at first `mode: count` ("Count only"). "Deliver" also adds the spam folder's `live_aliases` entries when an address goes Live. |
| `.default_agent` | "All other mail" row | |
| `.operator_senders` | "Senders you trust fully" | These senders' mail is not wrapped as outside content. The page warns: "Only your own team." |
| `.full_body_senders` | "Keep the whole text of mail from" | |
| `.alerts.bounce`, `.alerts.complaint` | 1.5 | |
| caps (`max_*`) | Advanced | Defaults kept unless changed. |
| `.groups` | Not shown | Made from the "Check every" choice of each address, plus one `default: true` group. |
| `.live_aliases` | Receive switch | Section 2.6. Never edited by hand. |
| `imap.outbound.send_as` | Send switch and "Agents that may send as this address" | Written only after the From test passed (1.3). With G13, also the sender name and the signature line (1.4). |
| `imap.outbound.allowed_recipients` | "Who may receive mail from your agents" | At first `["@<own domain>"]` (1.6); removed (Anyone) only by the person's click. |
| `imap.timers.watchdog` | "If nobody answers in N minutes, tell…" | `escalate_to` is the union of the agents chosen there; `ack_within` the shortest time chosen. The gateway has one watchdog for all urgent addresses, so the page shows one time and one list when more than one address is urgent. `poll_stale_after` and `cursor_stuck_after`: Advanced. |
| `imap.timers.postmaster_digest` | "Daily mail report" | |
| `imap.timers.sent_report` | "Weekly sent report" | |
| `imap.heartbeat` | Not shown | Only for a platform (`PLATFORM_URL`). |

### 3.2 The child's environment

The gateway reads its settings from the environment (and a `.env` beside its own code, which AI Maestro does not
write). AI Maestro passes these in `spawn`'s `env`:

| Key | Value |
|---|---|
| `PORT`, `BIND_ADDRESS` | A free port, `127.0.0.1` |
| `AIMAESTRO_URL`, `AMP_MAESTRO_URL` | `http://127.0.0.1:<AI Maestro port>` |
| `AMP_AGENT_ADDRESS`, `AMP_TENANT`, `AMP_SIGNING_KEY_FILE`, `AMP_AUTO_BOOTSTRAP=false` | From 2.5 |
| `AMP_API_KEY`, `ADMIN_TOKEN` | From the vault (secrets in the environment of one child process; with G2 they move to the pipe too) |
| `OUTBOUND_SOURCE` | `amp-pending` |
| `MAIL_IMAP_MODE` | `live` (the child runs only while a mailbox is connected, 2.1) |
| `MAIL_SMTP_MODE` | `live` if any address has Send on, else `off` |
| `STATE_DIR`, `ATTACHMENTS_PATH`, `ROUTING_FILE`, `CREDENTIALS_FILE` | Under `~/.aimaestro/email-gateway/` |
| `SETTINGS_READ_ONLY` | `true`: the gateway's own admin UI must not change settings behind the page (G4 keeps the reload trigger open in this mode). |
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

`<MAILBOX>` is the mailbox name in upper case with every other character made `_` (`desk-acme-example` →
`DESK_ACME_EXAMPLE`), as the vault allows only `A-Z`, `0-9` and `_`, at most 64 characters. If two mailboxes map to
the same name, the second gets `_2`. A long name is cut so the whole vault name fits 64 characters. The settings file keeps the mailbox → vault name map.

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
- **A stored password never goes to a new server.** Someone could change the incoming or outgoing server to their own
  machine and press Check now, and the stored password would be sent to it. So a change of IMAP or SMTP host, port or
  user name always needs the password typed again in the same form. The stored one is used only with the servers it
  was entered for.
- **Every change is logged** (`~/.aimaestro/email/changes.jsonl`, append-only from the app, kept 1 year): time, the
  browser's IP address, the change in words, the before and after values, never a secret and never mail content.
  The page shows the last 50 (1.9).
- **The risky changes ask first**: turning an address Live, Send On, "Anyone" as recipients, adding a trusted sender,
  a second sender for one address, turning the AI signature off, and Disconnect.
- **The mailbox is read-only for the gateway**: it opens folders with EXAMINE and fetches with `BODY.PEEK`. It never
  marks, moves or deletes mail. The one exception, with G12: it appends a copy of a mail it sent to the `\Sent`
  folder, only when the provider did not save one. It changes no existing mail. G12 goes through the gateway
  repository's security review like any write.

### 4.2 Where the secrets are, and who could read them

- The password goes from the form to AI Maestro once, then into the vault (Keychain, libsecret, DPAPI, or the
  encrypted file). The form field is cleared. It is not saved in the browser, the draft store or the change log.
- When the vault cannot write, the page does not store the password anywhere else. The common cases are the hosts
  this page recommends for email: a headless Linux server with no keyring, and a Mac where AI Maestro runs under pm2
  outside the login session. The vault's own fixes for these need a terminal. So the page offers one button: **Use
  the encrypted file store on this host** (the vault's `file` backend, `setSavedBackend('file')`), with one line that
  says what it means: the key is beside the data, so it protects against accidents, not against a program on this
  computer that looks for it (B021). The person can also follow the terminal fix instead.
- **Limit, stated honestly (B021):** every agent on a host runs as the same OS user as AI Maestro, so an agent that
  goes looking can read any secret on that host, the mailbox password included (for example through `aim-secret exec`
  or the Keychain). The vault keeps secrets out of chats, logs and process lists; it does not keep one agent from
  another. A company that does not want its agents' host to hold the mailbox password runs the gateway elsewhere
  (2.8). The page says this in one line under the password field.
- The temporary credentials file of phase 1 (2.4) exists for a few seconds at mode 0600 in a 0700 folder. G2 removes
  it.

### 4.3 Injection and untrusted input

- Every external command is `execFile`/`spawn` with an argument list, never a shell string: the gateway process
  and its one-shot check. The install itself runs no command (download, hash, write a file).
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
Maestro (`POST /api/v1/route`), addressed to `<agent name>@<tenant>.aimaestro.local`. Agent names are unique across
the network, so that AI Maestro delivers it locally, or forwards it by name to the agent's host through the normal
AMP routing, the same path any agent-to-agent message takes. A remote agent gets it through its relay queue, and a
suspended remote agent is woken (F163).

**Attachments are the exception.** The gateway saves attachments on its own host and puts the file path in the
message. An agent on another host or in its own machine cannot open that path. Phase 1 says so in the dropdown and in
the message. Phase 2 carries attachments with the message (AMP attachments or an AFP space, gateway item G10).

**How an agent on another host sends mail.** The agent sends its `emailReply` AMP message to the gateway's address
(`email-gateway-<host id>`). AMP routing brings it to the gateway's host, where it waits in the gateway's queue. The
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
| Google: no 2-Step Verification, or app passwords turned off by the admin (common in Workspace) | "Google offers app passwords only with 2-Step Verification on." / "Your Google admin turned off app passwords. Use Sign in with Google (phase 2), or ask the admin." | Phase 2 removes the need. |
| Microsoft mailbox | "Microsoft mailboxes need Sign in with Microsoft." | Form not offered. |
| IMAP turned off for the mailbox (Google Workspace admin setting; personal Gmail has IMAP always on) | "Your Google admin turned IMAP off for this account. Ask the admin to allow it." | |
| Server name or port wrong, or TLS certificate bad | "Could not reach imap.example.com on port 993." / "The server's certificate is not valid." | Never falls back to plain text. |
| No `Authentication-Results` in recent mail (common on small providers) | "Your provider does not mark which senders are real. Sender rules and trusted senders are off for this mailbox." | Needs G8; without G8 the gateway does not start such a mailbox. |
| Own-domain mail not authenticated | "Trusted senders" is not offered (1.2) | Otherwise the gateway would set the team's mail aside as forged. |
| Vault has no usable store (headless, pm2 outside the login session) | The button of 4.2 | |
| No organization name yet | The Connect form asks for it | 2.5 |
| Server changed for a connected mailbox | Every address back to Trial, with a note; password asked again | 2.6, 4.1 |
| Provider needs SMTP on port 587 (STARTTLS) | Send greyed with the reason | Until G9 |
| Paused agent past 4,000 waiting mails | Warning; at 5,000 the gateway stops recording more (the mail stays in the mailbox) | |
| Vault cannot write | The vault's own fix (4.2) | Nothing is stored elsewhere. |
| Download of the gateway fails or the hash does not match | "Could not install the email service: …" + Retry, + Install from file | Nothing unpacked. |
| Node too old | "The email service needs Node 22.23.4 or later." | Not started. |
| Gateway keeps crashing | "The email service keeps stopping." + last log lines + Restart | Backoff (2.1). |
| Going Live refused 3 times (busy mailbox) | "Mail is arriving fast. Try again in a minute." | The address stays Trial. |
| An agent is deleted or renamed | The address row turns red: "acme-sales does not exist any more. Pick an agent." | The gateway retries delivery to a missing agent and, after 5 tries, sets the mail aside (it stays in the mailbox). So when AI Maestro sees the agent go, it rewrites the route at once to the "All other mail" agent and tells the person. |
| The agent's host is offline | Nothing on the page; AMP queues the message on the way | Delivered when the host is back. |
| Gmail sends from the mailbox, not the alias (until the alias is in "Send mail as") | The From test (1.3) shows the `From` that arrived and the fix | Send stays Off until the test passes. |
| Provider other than Gmail: sent mail missing from the Sent folder | The From test shows "copy in Sent" (G12 appended it) | Until G12: "no copy in Sent; your provider does not keep one", and Send still turns on. |
| Two agents may send as one address | A warning when the second is added (1.4) | Allowed after the warning. |
| Mail reached an alias only by Bcc | Counted under "All other mail", which says so (1.3) | No header names the alias. |
| A person reads, archives or labels mail in the agents' mailbox | The page's rule: "This mailbox is for your agents." | Mail archived or deleted before the next check never reaches the agent. A person who must read an address uses a group or a separate account. |
| Too many programs connected (Google: 15 at once) | "Too many programs are connected to this mailbox." | AI Maestro uses at most 3 (2.9). |
| Near a daily limit (sends or download) | A warning at 80 % on the limits line | At the send cap, sends are refused with the reason (G14). |
| An agent writes to someone outside the allowed recipients | The agent gets `[EMAIL-FAILED]` with the reason; the page shows "Your agents can write only to @acme.example" | The gateway refuses before sending. |
| AI Maestro restarts | Nothing | The gateway restarts with it and continues from its place. |
| The state folder is lost, or its files are damaged | "The email service lost its place." + Start from now | 2.7 |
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
- Every route, copy, sender rule and send-as entry is written with bare agent names, and copies only as `agents`.
- A change of IMAP or SMTP host, port or user name without a new password is refused.
- Vault names: the mapping, the `_2` collision rule and the 64-character limit.
- Status mapping by `errors[].code` and `reasons`, one test per row of 2.7.
- The supervisor: restart backoff, the 5-in-10-minutes stop, the memory restart, SIGTERM on shutdown, the rollback of
  a failed update.
- Headless routes match the Next.js routes (as for every new route, B012).
- The change log: every write adds one line; no secret in it.
- i18n: every new string has a Spanish entry (the existing i18n test).
- Defaults: a new mailbox's settings equal the table of 1.10 (every address Trial, "All other mail" Off, Send Off,
  recipients `@<own domain>`, spam `count`, one agent per address, sender name and signature on).
- Send stays Off when the From test returns another address, and turns on only when it returns the alias.
- A second sender on one address shows the warning; copies are written as `agents`, not as senders.
- Choosing Anyone removes `allowed_recipients` only after the confirm; the change log has it.
- The limits line: counts from a fake `/api/stats`, the 80 % warning, and the "too many connections" message told
  apart from a refused password.
- No more than one one-shot command per mailbox at a time (the connection budget, 2.9).

Integration (the gateway's fake IMAP and SMTP servers, `src/__tests__/fake-imap.ts`):

- A person's path from an empty install: Connect with a password, the check finds three addresses, pick agents, Trial
  shows counts, Live delivers the next mail to a local agent and to an agent on a second test host, Send On sends with
  the alias as `From`.
- Restart of AI Maestro in the middle of a delivery: no mail lost, at most one duplicate.
- Import of an existing `routing.yaml`, credentials file and state file.
- A mailbox whose provider adds no `Authentication-Results` (G8), and one that needs SMTP on port 587 (G9).
- Going Live while new mail arrives between the UIDNEXT read and the next check: no mail before `from_uid` is
  delivered, every mail from it on is.
- A server change on a connected mailbox: the password is asked again, every address goes back to Trial.
- Two hosts with gateways: each registers under its own name; agents on both hosts get mail.
- The From test against a fake SMTP that rewrites `From` (Send stays Off) and one that does not (Send turns on).
- Sent copy: a fake IMAP that saves sent mail (no append) and one that does not (one append, G12); never two copies.
- A reply to a mail with a `References` chain carries the whole chain plus the parent's id (G11).
- The sender name and signature are on every sent mail, also when the agent's request leaves them out (G13).
- Mail to an alias only by Bcc goes to "All other mail".
- The fake IMAP counts open connections: never more than 3 from AI Maestro and the gateway together.
- The daily send cap refuses the next send with the reason (G14).

By hand, before each phase ships:

- A real Google Workspace mailbox with an app password, on macOS and on Linux, the browser on another computer of the
  network. With one alias not yet in "Send mail as" (the From test must fail and show the fix), then added (it must
  pass), and a person's mail client open on the account at the same time.
- A real Fastmail or Zoho mailbox (another provider).
- A headless host managed from another host's page.

The tests never start or stop tmux.

---

## 9. Rollout

**Phase 1: one mailbox, password form (the core).** The page, the supervisor, install and update, one mailbox per
host, the password form and the check, Receive Off/Trial/Live, Send Off/On, the address rules of 1.4 (copies, sender
rules, urgent rules, who may send), "Pause these agents", "Who may receive mail", status, the change log, the Doctor
check, the defaults of 1.10, the From test, the limits line. Gateway items G0, G2, G3, G4, G6, G8, G11, G12, G13,
G14 (G9 if a phase 1 test provider needs port 587). Behind no flag: the page does nothing until the person connects a
mailbox.

**Phase 1b: the rest of the mailbox rules.** The urgent watchdog, the daily and weekly reports, bounce and complaint
alerts, business hours, the spam folder choice, Advanced, and Import (section 7) with the old gateway's place.

**Phase 2: Sign in with Google and Microsoft.** OAuth 2.0, XOAUTH2 for IMAP and SMTP (G1), STARTTLS (G9), a
per-address send mode (G5), attachments for agents on other hosts (G10), more than one mailbox per host.

**Phase 2b: receive-only addresses by inbound webhook** (2.10). The Advanced "Receive-only address" card: MX check,
the service's inbound route, the tunnel path to the gateway's `/inbound`, Receive Off/Trial/Live. Gateway item G15.

**Phase 3: hosted elsewhere.** The status view and approval card for a gateway on another machine (1.8, 2.8), then
the settings API if a platform asks for it, and "Move to host".

### 9.1 Sign in with Google and Microsoft: the limits

- **Google.** Reading mail over IMAP needs the scope `https://mail.google.com/`, which Google calls *restricted*. An
  app that any Google user can use must pass Google's verification, which takes weeks. Google also asks for an
  independent security assessment (CASA, yearly) when restricted data passes through the app maker's servers; a
  self-hosted install where the mail stays on the user's own computer may not need it. This must be confirmed with
  Google before it decides Q1. Without verification, an app in "testing" status works for at most 100 named test
  users, and their sign-in expires after 7 days, which is no use for a mailbox that must stay connected. A Google
  Workspace admin can make an **internal** app in the company's own Google Cloud project: then only the company's
  users can use it, and no verification is needed. Personal `gmail.com` accounts cannot use an internal app; they use
  the password form (an app password).
- **Google redirect.** Google sends the person back to the app after sign-in. For an installed app, it allows only
  `http://127.0.0.1` / `localhost` or an HTTPS address it can verify, not `http://192.168.1.20:23000`. So when the
  browser is not on the AI Maestro computer, the redirect page will not load. The page then asks the person to copy
  the address from the browser's address bar and paste it in (the code is in it). This works, but it is one extra
  step. Google has no device-code sign-in for mail scopes.
- **Microsoft.** IMAP and SMTP need `https://outlook.office.com/IMAP.AccessAsUser.All`,
  `https://outlook.office.com/SMTP.Send` and `offline_access`. The first choice is the device code flow ("go to
  microsoft.com/devicelogin and type ABCD-1234"): no redirect address, any browser. Many tenants block the device code
  flow with Conditional Access (Microsoft recommends it), so the page falls back to the code flow with PKCE and the same
  paste-back as Google. A tenant admin may have to consent once for the organization, and SMTP AUTH must be on for the
  mailbox (it is off by default in many tenants; the page says how to turn it on). Microsoft sends only through
  `smtp.office365.com:587` with STARTTLS, so it needs G9. A shared app used by many organizations needs Microsoft
  publisher verification: many tenants block user consent to unverified multi-tenant apps. There is no paid assessment.
- **Who owns the app (the OAuth client id).** This is open (Q1). The options:

| Option | For the person | For the project |
|---|---|---|
| A. Each person brings their own client (a Google Cloud project, internal; an Entra app registration) | A guided 10-minute setup in the provider's web console, with the values pasted into the page. No terminal. Works for Workspace and Microsoft 365, not for personal Gmail. | Nothing to maintain. |
| B. One shared client of the project, built into AI Maestro | One click. | Google verification (and CASA if Google asks for it); the project is the name on the consent screen for every user; a client secret in an open-source app is public (allowed for installed apps with PKCE, but Google may still review it). |
| C. Shared for Microsoft, bring-your-own for Google until verified | One click for Microsoft; the guided setup for Google; the password form for both and for personal Gmail. | Microsoft publisher verification only. |

  The recommendation is **C**. The password form stays for everyone, in every phase.
- **Tokens.** The refresh token goes to the vault. The gateway gets it at start and renews the short-lived access
  token itself (G1). If the provider revokes it, the mailbox shows "Sign in again" and a button.

### 9.2 Follow-up guides (not in this spec)

The page links to these; writing them is separate work:

- **An outreach subdomain**: its own subdomain and mailbox user, SPF, DKIM and DMARC, warm-up, and why never the main
  domain or a transactional service.
- **A transactional service by file**: notifications, forms and reports on a subdomain, with the gateway's existing
  Mandrill setup (its README).

---

## 10. Effort

For one engineer who knows the codebase, with tests. Agent-assisted work is faster on the code, not on the provider
consoles, the gateway's security review or the real-mailbox checks.

| Part | Days |
|---|---|
| Supervisor in `server.mjs`: spawn, env and pipe, backoff, memory watch, logs, shutdown, start only with a mailbox | 4 |
| Install and update: pinned single file, hash, rollback, offline file | 2 |
| Settings model and the writer to `routing.yaml`, env and secrets, with validation and vault names | 5 |
| Registration in-process with approval, per-host name, organization prompt | 2 |
| Off/Trial/Live and Send: UIDNEXT, waiting for the next check, accepted/refused, retries, server change | 4 |
| Vault store fallback button and the "password again on server change" rule | 1 |
| Services, Next.js routes, headless routes | 2 |
| The page: mailbox card, address table, address rules, connect form, check result, status, i18n and Spanish | 7 |
| The field guards: the From test that blocks Send, the limits line, the defaults of 1.10, the second-sender warning, sender name and signature, the Bcc and "for your agents" notes | 3 |
| Status mapping by error codes, Doctor check, trial and quarantine counts | 2 |
| Change log | 1 |
| Tests and two real-mailbox runs | 7 |
| **Phase 1 in AI Maestro** | **about 40 days (8 weeks)** |
| Gateway items G0, G2, G3, G4, G6 (with the From test), G8, with that repository's security review | 10 to 12 |
| Gateway items G11 (References chain, 1), G12 (copy in Sent, a write, 2 with review), G13 (sender name and signature, 1), G14 (daily counters and send cap, 2) | 6 |
| **Phase 1b** (mailbox-wide rules panels, Import with the old place) | **7 days** |
| **Phase 2** (OAuth in the page 7, G1, G5, G9, G10 in the gateway 10, provider docs and real runs 4) | **about 21 days**, plus Google's review time if option B |
| **Phase 2b** (receive-only card, MX and tunnel checks, the one exposed path 5; G15 in the gateway 2; a real run 1) | **about 8 days**, plus the service account and DNS |
| **Phase 3** (status view and approval card, then settings API and Move to host) | **8 days**, plus the platform side |

So phase 1 is about 11 weeks for one person, gateway work included (it was 9 to 10 before the field guards: 4 days
in AI Maestro, 6 in the gateway), or about 8 weeks with the gateway items done in parallel by a second person. The biggest risk is the real-world mailbox variety: providers that differ in how they
show authentication results, aliases, SMTP ports and Sent folders. The phase 1 test with two real providers is there
to find it early.

---

## 11. Work in the gateway repository

The page needs these changes in 23blocks-OS/aimaestro-gateways. They follow that repository's own process (and its
security review).

| Id | Change | Why | Phase |
|---|---|---|---|
| G0 | Publish each email-gateway release as one self-contained file (bundled with its dependencies, no `tsx`, no `npm`; the built admin UI beside it) with its SHA-256, as a GitHub release asset. Today the last release is v0.1.6 with no assets; 0.2.17 is on `main` only, and `npm start` needs `tsx`, a dev dependency | A pinned, hashed install that works on Windows, offline and with a bundled Node | 1 |
| G1 | XOAUTH2 for IMAP (`imapflow` `accessToken`) and SMTP (`nodemailer` OAuth2), with the refresh in the gateway (the gateway's own F001 item 2) | Sign in with Google and Microsoft | 2 |
| G2 | Read the credentials (mailbox passwords, the AMP key, the admin token) from an inherited pipe (for example `CREDENTIALS_FD=3`) as well as from a file | No secrets file on disk, even for seconds | 1 |
| G3 | Export the routing validator (`parseRouting`) as a function AI Maestro can call | AI Maestro never writes a file the gateway refuses | 1 |
| G4 | A reload trigger (`POST /api/config/reload` with the admin token, or SIGHUP) that is allowed when `SETTINGS_READ_ONLY=true`. The reload itself exists (`reloadRouting`) | A switch on the page takes effect at the next check, with no restart | 1 (restart works without it) |
| G5 | A per-address send mode (`send_as.<addr>.mode: off/shadow/live`), independent of `live_aliases` | Send Trial per address, and Send without Receive Live | 2 |
| G6 | (a) A one-shot command `--check-mailbox` that needs no running server: sign in, folders, the special-use spam folder, `UIDNEXT`, the authserv-ids seen, whether own-domain mail is authenticated, and own-domain addresses with counts from the last N headers; (b) in the token-protected `/api/stats`: per-alias trial counts (from the existing `not-live:<alias>` counters), quarantine counts, and `liveAccepted` / `liveRefused` per `live_aliases` entry. `/health` stays free of addresses; (c) a one-shot `--test-send <alias>`: send one mail from the alias to the mailbox, find it by Message-ID, return its `From` and whether a copy is in `\Sent` | The check of 1.2, the cut-over of 2.6, the counts of 1.3 without parsing logs, and the From test that gates Send | 1 |
| G7 | (later) A per-address "ignore" so Off writes no log line at all | Off is quieter than Trial | later |
| G8 | `authserv_id` optional: without it every sender is outside, and sender rules, urgent rules and trusted senders are off for that mailbox | Providers that add no `Authentication-Results` | 1 |
| G9 | SMTP with STARTTLS on port 587 (`requireTLS`, certificate checked), beside implicit TLS on 465. Today `secure: true` is fixed | iCloud, Microsoft 365, Outlook.com and others send only on 587 | 2 (1 if needed) |
| G10 | Attachments carried with the message (AMP attachments or an AFP space), not as a path on the gateway's host | Agents on other hosts and remote agents get the files | 2 |
| G11 | Threads: give the agent the mail's `references`; on a reply, set `References` to the parent's `References` plus its Message-ID (today it is the parent's id only, `smtp.ts` `buildMail`) | Long threads stay one thread in every client | 1 |
| G12 | After an SMTP send, look for the Message-ID in the `\Sent` folder and append the copy over IMAP only when it is missing (Gmail saves its own). The only write the gateway makes to a mailbox: one APPEND, never a flag, move or delete. Report "copy in Sent" per send in `/api/stats` | The person and the agent find what was sent, on every provider | 1 |
| G13 | Per-address sender name and signature line in `send_as` (`from_name`, `signature`), applied by the gateway to every send from that address; the agent's own `fromName` cannot replace them | The AI disclosure cannot be dropped by an agent | 1 |
| G14 | Daily counters per mailbox in `/api/stats` (mails and recipients sent, IMAP bytes read) and a daily send cap per mailbox (`limits.max_sends_per_day`), refused with `[EMAIL-FAILED]` and the reason | The limits line of 1.3; the mailbox never meets the provider's own stop | 1 |
| G15 | Receive-only webhook: a configured public webhook URL per tenant for the signature check (today `https://email.<tenant>.<EMAIL_BASE_DOMAIN>/inbound`, tenant from the host name); a `mandrill` section with webhook keys and no API key (receive only); Off and Trial for webhook addresses as for IMAP | Receive-only addresses behind a tunnel, with the page's switches (2.10) | 2b |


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
7. **Mandrill on the page?** **Recommended: no for sending.** Mandrill needs DNS changes and a paid account; sending
   through it stays a file setup for those who have it today, and the page only points to it ("Which setup fits",
   9.2). The page is for "my mailbox". Its inbound webhook comes to the page in phase 2b (2.10, Q11).
8. **Can the person turn an address Live with no Trial first?** **Recommended: yes**, with the confirm dialog. Trial
   is offered first and shown as the default, but not forced.
9. **Node version.** The gateway needs Node 22.23.4 or later (or 24.22.1 or later); AI Maestro accepts any Node 22.
   Raise AI Maestro's own minimum to match, so the installers put the right Node in place?
   **Recommended: yes**, in the release that ships phase 1. Otherwise a person on an older Node meets a terminal step.
10. **Agents on other hosts in phase 1, without attachments?** **Recommended: yes**, with the note in the dropdown
    and in the message; attachments follow in phase 2 (G10). Most mail is text, and limiting phase 1 to agents on the
    gateway's host would hide the multi-host design until phase 2.
11. **Receive-only addresses: how does the webhook reach a host on a local network?** (2.10) **Recommended: a
    tunnel that exposes only the one webhook path (way A)**, guarded by the service's signature, in phase 2b. A hosted
    relay (way B) only if people will not open even one path, because someone must run it and it holds mail.

Decided by recommendation, from the field experience (no longer open):

- **Who may receive mail, at first:** only the mailbox's own domain, until the person chooses Anyone (1.6).
- **AI disclosure, at first:** sender name "<First name> from <Company>" and the signature on; the person may turn
  it off with a confirm (1.4).
- **Send:** blocked until the From test passes (1.3).
