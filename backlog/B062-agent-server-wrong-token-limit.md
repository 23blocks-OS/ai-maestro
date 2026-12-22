# B062 — The agent server has no limit on wrong tokens

**Status:** Completed
**Type:** Bug
**Created:** 2026-12-11

## Description

The agent server of a remote agent (`agent-container/agent-server.js`, `authorized()`) compares the bearer token and answers 401, with no limit. A platform measured 30 wrong tokens in 7 s: 30 times 401, no 429, no delay. The wrong-token limit already exists in `agent-container/lib/access-token.mjs` (5 wrong tokens in the window, then a delay and 429), but `authorized()` does not use it.

## Why It's Needed

A remote agent can be reached over a public HTTPS route. The tokens are 256-bit, so this is defence in depth, but a platform's security check requires it.

## Business Case

Platforms that run remote agents on public routes need it to pass their security review.

## Implementation Plan

Count wrong tokens per source address in `authorized()` with the limiter in `access-token.mjs`: after the limit, 429 with `Retry-After`, and one log line. A request with no token is not counted, and a correct token always passes (as for F058). The same for WebSocket upgrades. Tests in `agent-server-api.test.js`.
