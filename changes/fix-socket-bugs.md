### Fixed
- **The phone's terminal no longer drops every minute or so** — the server cut a terminal that also shows the chat after 60 to 90 seconds, even when its connection was healthy.
- **Terminals and chats of a host that asks for an access token work from your other hosts** — the connection now carries the token saved in Settings → Hosts.
- **The chat keeps updating after an agent restarts** — with the agent's terminal also open, the chat looked connected but showed nothing new until you reopened it.
- **The chat shows what the agent is doing also when you opened the chat before the terminal.**
- **Agents that listen on the messaging socket (`/v1/ws`) get their messages as they arrive** — on a host with the dashboard they did not come through.
- **Streaming: one session per agent, on the right computer** — two clients could start two sessions of one agent, and a container or remote agent was started on this computer instead of its own. The first now share one; the second is refused with a reason.
- **The chat of a container agent says that it cannot type into it**, and a chat message that fails for any reason is marked as failed. It is never typed into the terminal as raw text.
- Keys and messages sent the moment a terminal or stream opens are no longer lost, and closed terminals and dashboards no longer leave connections behind on the server.
