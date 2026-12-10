# B048 — Creating an agent on another host makes its folder on this computer, with this computer's home path

**Status:** Done
**Type:** Bug
**Created:** 2026-12-09

## Description

`AIMAESTRO_API_BASE=http://<other host>:23000 aimaestro-agent.sh create <name> --dir ~/agents/<name>` creates the agent on the other host, but:

- the project folder (with its CLAUDE.md, .claude/ and git repository) is created on **this** computer, not on the host where the agent lives;
- `--dir` is expanded with this computer's home folder (`/Users/<local user>/...`), which does not exist when the other host has a different user name (seen: `/Users/juanpelaez` here, `/Users/juancarlospelaez` on mac-mini).

The other host then refuses to start the session ("Working directory ... does not exist"). Found 2026-12-09 while creating the F139 checker agent on mac-mini; fixed by hand (copy the folder, PATCH workingDirectory).

## Why It's Needed

Agents live on many hosts (multi-host rule). Creating one on another host from any computer, or from an agent, must work in one step.

## Implementation Plan

1. When the target host is not this one, send `--dir` as given (with `~`), and let the target host expand it and create the folder and starter files (`POST /api/agents` with a create-folder flag), instead of creating them locally.
2. Test: create on a host with a different home folder; the session starts in the right folder; nothing is created locally.
