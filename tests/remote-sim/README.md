# Remote-agent simulation

AI Maestro driving a remote agent, end to end, in Docker: AI Maestro in headless mode in one container, the agent's
machine (`agent-server.js` and fake programs) in another, on a private network. It shows with evidence what works and
what does not. It is not part of `yarn test`.

```bash
tests/remote-sim/run.sh            # build, start, run every scenario (about 25 minutes)
tests/remote-sim/run.sh s3 s6      # only some scenarios
tests/remote-sim/run.sh clean      # remove everything the simulation made
```

Results: `tests/remote-sim/out/report.md` (one row per scenario) and `out/results.json` (steps, expected, observed,
evidence). `out/` is ignored by git.

## What runs

| Container | Image | Address | What it is |
|-----------|-------|---------|------------|
| `aim-sim-maestro` | `aim-sim-maestro` (tools only) | 10.239.0.10, host `127.0.0.1:23900` | `tsx server.mjs` with `MAESTRO_MODE=headless`, its own `HOME`, the file vault and organization `acme`. The repository is mounted read-only at `/app`; its Linux `node_modules` is the named volume `aim-sim-node-modules` (about 1.1 GB) |
| `aim-sim-agent-1` | `aim-sim-agent` | 10.239.0.20, no published port | `agent-server.js` (restarted by `fake/agent-entry.sh` with the env in `~/sim.env`, so a test can rotate tokens and restart only the agent server) |

The network `aim-sim-net` is 10.239.0.0/24: AI Maestro refuses a remote `apiUrl` that is not a private address over
http. Everything carries the label `aim-sim=1` or a name `aim-sim-*`; `run.sh clean` removes only those.

The fake `claude` and `codex` (`fake/`) record their argv, cwd, every environment variable name and a short sha256 of
anything that looks secret (never the value) to `/tmp/sim-out/launches.jsonl`. Variant A (`~/sim-variant`) keeps
running, writes a hook-like state file so the agent server reports `idle`, and logs every line typed into it to
`/tmp/sim-out/typed.jsonl`. Variant B prints `Not logged in` and exits.

## Safety

- `run.sh` stops when the disk has less than 25 GB free (`MIN_FREE_GB`), before each build and every 15 s of the
  install. No repository files or `node_modules` are baked into an image.
- Nothing runs on the host but `docker` and the driver: no host tmux, no host AI Maestro, no `~/.aimaestro`.

## Scenarios

| # | What |
|---|------|
| s1 | Create a remote agent through the API, start its machine with the tokens, heartbeat, visible in `/api/agents` and `/api/sessions/activity` |
| s2 | Wake into a new session 20 times with hibernate between |
| s3 | What the remote program receives (argv, env) against what a local wake builds; AI Maestro secrets in the program's env |
| s4a | `docker pause` without deregister: how long it reads running; `/term` and `/term?chatOnly=1` meanwhile |
| s4b | Deregister, pause, wake while paused, resume, wake: no second program |
| s5 | Rotate tokens (F154), restart only the agent server: heartbeat with the new token; env of programs started later |
| s6 | F157 restarts: exit, quick exits (variant B), hibernate, agent-server restart, and a person typing in the shell |
| s7 | AMP message while running, while paused and deregistered, after resume |
| s8 | Chat socket (`chatOnly=1`) for a remote agent |
| s9 | F156 `noResize=1` through AI Maestro |
| s10 | `docker stop` without deregister: time to offline |
