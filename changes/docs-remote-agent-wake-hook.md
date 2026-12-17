### Added
- **Spec: wake a suspended remote agent when a message arrives (F163)** — the approved design (Juan, 2026-12-17), code in its own PR. When a
  message is queued for a remote agent that asked to be woken by messages and is not live, AI Maestro asks the
  platform that runs the agents' VMs to wake it. See `docs/design/remote-agent-wake-hook.md`.
