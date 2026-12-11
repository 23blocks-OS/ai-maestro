# F153 — Events for a platform that runs AI Maestro

**Status:** Todo
**Type:** Feature
**Created:** 2026-12-11

## Description

Webhooks for three events: an agent needs a person, it no longer does, and a message arrived for a person. A failed event is sent again.

## Why It's Needed

A company that runs AI Maestro for its customers sends its own notifications. It needs to know what happened without going through our phone app, our push account or our ring relay.

## Business Case

Its customers do not depend on our services, and we carry no duty for their notifications.

## Implementation Plan

Design: `docs/design/webhook-events.md`, waiting for Juan's review.
