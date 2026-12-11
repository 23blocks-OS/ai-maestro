### Security
- **Wake, hibernate and runtime mode call only your own hosts** — the request could name any address in `hostUrl`, and the server called it and returned the answer. It now picks one of the configured hosts. An edit of an agent can no longer change the host it lives on.
