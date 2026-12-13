# F166 — A lent company address ends on a date

**Status:** Proposed
**Type:** Feature
**Created:** 2026-12-13

## Description

A member registered through `POST /api/v1/register` (a contractor with a company address) gets an optional end time,
`metadata.amp.expiresAt`, set by a host default, at approval, or later. At that time its API keys stop
(`expires_at`), a sweep deregisters it as AMP 03 deregistration does, mail to the address gets 404 `not_found`, and the
name is held for 30 days. Spec: [docs/SPEC-ADDRESS-EXPIRY.md](../docs/SPEC-ADDRESS-EXPIRY.md).

## Why It's Needed

- Today a lent address never ends. Someone must remember to delete it.
- AI Maestro keeps no 30-day hold after deregistration, so an ended name is free for anyone at once.

## Business Case

Temporary work with outside agents needs temporary access that ends by itself. It is the basis of a Contractors list.

## Implementation Plan

1. Record field, key `expires_at` sync (also in `rotateApiKey`), the sweep, the checks next to each `pending` check.
2. The hold in `registerAgent`.
3. `PATCH /api/registrations/:id`, `expiresAt` on approve, `defaultExpiryDays`, `GET /api/registrations?status=`;
   headless twins; tests.
4. Propose upstream: `expires_at` on registrations, a 410 code for an ended address.
