### Added
- **Spec: wake a suspended remote agent when a message arrives (F163)** — a design for review, no code yet. When a
  message is queued for a remote agent that asked to be woken by messages and is not live, AI Maestro asks the
  platform that runs the agents' VMs to wake it. See `docs/design/remote-agent-wake-hook.md`.
