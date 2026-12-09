# F143 — The default working folder for new agents is a setting

**Status:** Todo
**Type:** Feature
**Created:** 2026-12-09 (from the unfiled "configuration system for app options" line)

## Description

New agents get `~/agents/<name>` as their working folder (`defaultAgentDirectory` in `lib/working-directory.ts`). Let the host owner change that base folder in Settings.

## Why It's Needed

The base folder is hardcoded. People keep projects elsewhere (another disk, a shared folder), and today they must change each new agent's folder by hand.

## Business Case

A small setting that removes a repeated step when creating agents.

## Implementation Plan

1. A host setting for the base folder, default `~/agents`.
2. `defaultAgentDirectory` reads it; one folder per agent stays enforced.
3. A test: a new agent gets `<base>/<name>`.
