# F135 — Build once, ship the build to every host

**Status:** Proposed
**Type:** Feature
**Created:** 2026-12-02

## Description

Today `update-aimaestro.sh` runs `yarn build` on every host. Build AI Maestro once per release (in CI, from the release
tag), publish the `.next` output as a release asset, and have `update-aimaestro.sh` download and unpack it when one
matches the commit it pulled. It builds locally only when no asset matches (a branch, a local change, a fork).

## Why It's Needed

Juan, 2026-12-02: "why is that every change and deployment of this software now takes forever and we spend more time on
deploy than writing code?" Measured that day: a deploy takes about 5 minutes per host and 10 on macbook; about 3 of
the 5 are the Next.js build, repeated on every host. mini-lola (4 GB) is near its memory limit when it builds.

## Business Case

- A deploy to all hosts takes about 1–2 minutes instead of 5–10.
- Small hosts (mini-lola, Raspberry Pi class) no longer need the memory to build.
- Every host runs the same bytes that CI tested.

## Implementation Plan

1. CI: on `release: published`, build and upload `next-build-<sha>.tar.zst` (`.next` without `cache/`) as a release
   asset, with a SHA-256 file. Effort: S.
2. `update-aimaestro.sh`: after the pull, if `HEAD` is a release tag with that asset, download, check the SHA-256,
   unpack into `.next-build`, and swap it in as the build step does today; otherwise build. Effort: S.
3. Check what is platform-specific: `.next` is JS, but native modules (node-pty) still build per host in
   `yarn install`; confirm the Linux and macOS hosts can share one build. Effort: S.
4. Skip the "reinstall scripts and skills" step when the plugin commit did not change. Effort: S.

Open: GitHub release assets are public (the build is of public code, so that is fine); private modules are not part of
the build.
