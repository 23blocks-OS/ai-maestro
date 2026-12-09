### Security
- **Agent containers require a token off loopback** — The agent server in `agent-container/` checked no credential on the terminal WebSocket and listened on all interfaces. It now follows AI Maestro's access model (F058). A request from loopback passes. Every other request, and the `/term` upgrade, needs the agent's token (`AGENT_TOKEN` or `AGENT_TOKEN_FILE`, constant-time compare). The server listens beyond loopback only when a token is set. Browsers are held to the dashboard's Origin. `/health` is open and answers `{"status":"ok"}` only.
- **Container agents get their own token** — AI Maestro creates one random token per Docker agent in `~/.aimaestro/agents/<id>/agent-token` (0600, never in the registry). It publishes the container's port on `127.0.0.1` only and presents the token when it opens the terminal.
- **Heartbeat checks the agent's token** — `heartbeat()` refuses an agent that has a token unless the token comes with the heartbeat. Both the Next route and the headless router call it. The agent server and the hook (plugin 1.19.50) send the token.

### Changed
- **AWS cloud deploys (EC2, ECS) are disabled until a follow-up** that passes a per-agent token. The EC2 path now ships the agent server's `lib/` files.
