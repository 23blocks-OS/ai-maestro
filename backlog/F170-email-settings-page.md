# F170 — Connect email from one page (Settings → Email)

**Status:** Proposed
**Type:** Feature
**Created:** 2026-12-17
**Design:** [docs/design/email-page.md](../docs/design/email-page.md)

## Description

A new Settings section, **Email**. The person connects a mailbox (an email address and an app password on day one;
Sign in with Google and Sign in with Microsoft next), picks an agent for each address of the mailbox, and turns each
address Off, Trial (shows what would arrive, delivers nothing) or Live. Sending as an address has its own switch. The
page shows, in plain words, if the mailbox is connected, when it was last checked, how much mail waits, what is wrong
and how to fix it.

Underneath, AI Maestro installs, starts, stops, updates and health-checks the existing email gateway
(23blocks-OS/aimaestro-gateways, `email-gateway`, 0.2.17 or later) as a child process of its server, and writes the
gateway's settings for the person. Secrets go straight to the vault and are never shown again. The same functions
serve headless hosts.

The defaults come from field experience (an install running one shared mailbox with 18 aliases and 7 agents since
October): one shared mailbox with one alias per agent, every address in Trial, "All other mail" Off, Send blocked
until a test shows the alias arrives as the `From`, agents write only to the company's own domain until the person
chooses Anyone, a sender name and an AI disclosure signature on, spam counted and not delivered. The design opens
with "Which setup fits": when an agent needs its own mailbox, when a transactional service fits (never for
conversations or cold outreach), and receive-only addresses by inbound webhook (a later phase).

## Why It's Needed

The operator, on 2026-12-17, about connecting a company's email today (terminals, scripts, server images and another
team's operator): "WHY THERE IS NOT JUST A FUCKING OPTION IN THE APP TO CONNECT THE FUCKING EMAIL", and "THAT WILL
WORK FOR ANY USER IN THE PLANET OR DO I NEED TO LEAVE [the platform operator] AVAILABLE FOREVER?"

Today the steps are a hand-written `routing.yaml`, a credentials file, a `.env`, a pm2 command or a VM image, a
one-time AMP registration from a setup machine, and a 15-step checklist. Only a person who knows all the parts can do
it.

## Business Case

- Email is the first thing most companies want their agents to handle. A product where it takes an engineer is not a
  product anyone else can install.
- Self-serve removes a support dependency on one person, for every new install.
- The gateway already passed a security review. The page adds no new mail engine, only the setup, so the risk is
  in setup mistakes, which the page prevents by checking every value before it is used.

## Implementation Plan

Full design: [docs/design/email-page.md](../docs/design/email-page.md). In short:

1. **Phase 1 (about 11 weeks for one person, about 8 with the gateway work in parallel):** supervisor in
   `server.mjs`; pinned, hashed single-file install and update; settings model and the writer to the gateway's
   files; services, Next.js and headless routes; the page with the password form and check, one mailbox,
   Off/Trial/Live and Send, the address rules; the field guards (From test before Send, provider limits, defaults,
   sender name and disclosure); status, Doctor check, change log. Gateway items G0, G2, G3, G4, G6, G8, G11, G12, G13
   and G14 (section 11 of the design).
2. **Phase 1b (about 1.5 weeks):** the mailbox-wide rules (watchdog, reports, alerts, business hours, spam folder),
   Advanced, and import of an existing setup.
3. **Phase 2 (about 4 weeks):** Sign in with Google and Microsoft (OAuth 2.0, XOAUTH2; G1), STARTTLS (G9), per-address
   send mode (G5), attachments for agents on other hosts (G10), more than one mailbox.
4. **Phase 2b (about 8 days plus the service account and DNS):** receive-only addresses by inbound webhook, through
   a tunnel that exposes one path (G15).
5. **Phase 3 (about 2 weeks plus the platform side):** a gateway hosted elsewhere, its approval card, Move to host.

Open questions for the operator: section 12 of the design.
