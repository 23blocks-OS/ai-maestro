### Added
- **A suspended remote agent wakes when a message arrives (F163)** — when a message is queued for a remote agent
  (its own VM) that has "wake on message" set and is not live, AI Maestro asks the platform that runs the VM to wake
  it (`POST {url}/internal/v1/runtimes/{runtimeId}/wake-agent`, body `{"agent_id"}` only). The 5-minute inbox poll
  does the same for mail already in the agent's relay queue. Throttled per message (`handOverDue`) and per agent (one
  call in flight, 3-minute cooldown); a 429 waits, a 403 reads the vault token again once, a 404 stops for that
  agent. Messages with injection flags never wake an agent. Off unless `~/.aimaestro/remote-wake.json`
  (`url`, `runtimeId`) and the vault entry `AIM_REMOTE_WAKE_TOKEN` exist. Doctor check `remote-wake-hook`, log
  lines `[RemoteWake]`. A remote agent whose VM runs but whose program is hibernated is woken through its agent
  server instead (this path, too, only on a host where the hook is configured). Spec: `docs/design/remote-agent-wake-hook.md`.
