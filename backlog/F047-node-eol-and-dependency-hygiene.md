# F047 - Dependency hygiene: Node end of life, scheduled audit, npm supply chain

**Status:** In Progress (Node 24 .nvmrc, engines >=22, CI on Node 22 and 24, install.sh refuses Node below 22, containers off Node 20; left: an end-of-life warning in update-aimaestro.sh, a weekly audit in CI, --ignore-scripts, a minimum release age)
**Type:** Feature
**Created:** 2026-10-28
**Source:** Security round, 2026-10-28.

## The state

Node 20 is end of life. The 2026-10-21 Node security release covers only 22.23.4, 24.22.1 and 26.12.1. AI Maestro hosts still run Node 20 (one host's login shell has Node 16). Several npm worms went around in 2026.

## Why

An unpatched Node on every host, and installs that run arbitrary package scripts, are two cheap ways in.

## Work

- Node check in `update-aimaestro.sh`: warn (not block) on an end-of-life or unpatched Node, and say which version to move to.
- The same check in the dashboard (see F048).
- An `engines` field in `package.json` set to a supported range.
- Document the upgrade path per host type (nvm, system package, pm2 shebang and PATH quirks).
- A scheduled `yarn audit` in CI (weekly) that opens or updates one issue when findings exist.
- npm supply chain: where native modules allow, lockfile-only installs with `--ignore-scripts` and an explicit rebuild for the few that need it; a minimum release age before adopting new versions.
- Decide which of these are warnings and which fail CI.

## Progress

- 2026-11-06, 0.106.72: Node 24 pinned (`.nvmrc`), installers updated, CI runs on 24. All three hosts on Node 24.22.2 the same day; 0.106.73 adds `engines` and drops 20 from CI. Still on Node 20: `Containerfile`, `agent-container/Dockerfile`, `infrastructure/terraform/aws-agent/user_data.sh`.
- 2026-12-08: those three moved off Node 20. `Containerfile` and `agent-container/Dockerfile` install Node 24 (the `.nvmrc` pin); `user_data.sh` installs Node 24 from the NodeSource rpm repo. Found when a `yarn install` on a Node 20 image refused `engines` (tct-cto, Heyo build job us5~job-0cb764cf4588).
