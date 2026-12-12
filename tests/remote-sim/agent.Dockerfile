# A remote agent's machine for the simulation: agent-server.js and fake programs (no real credentials).
# Build context: the repository root.
FROM node:24-bookworm-slim
LABEL aim-sim=1
RUN apt-get update && apt-get install -y --no-install-recommends tmux procps python3 build-essential ca-certificates curl && rm -rf /var/lib/apt/lists/*
RUN groupmod -n claude node && usermod -l claude -d /home/claude -m node
WORKDIR /app
COPY agent-container/package.json ./
RUN npm install && npm cache clean --force
COPY agent-container/agent-server.js ./
COPY agent-container/lib ./lib
COPY tests/remote-sim/fake/claude tests/remote-sim/fake/codex /usr/local/bin/
COPY tests/remote-sim/fake/fake-program.js tests/remote-sim/fake/agent-entry.sh /opt/sim/
RUN chmod +x /usr/local/bin/claude /usr/local/bin/codex /opt/sim/agent-entry.sh \
 && mkdir -p /workspace /home/claude/.aimaestro/chat-state /home/claude/.agent-messaging/agents /tmp/sim-out \
 && chown -R claude:claude /workspace /home/claude /tmp/sim-out
USER claude
ENV HOME=/home/claude WORKSPACE=/workspace AGENT_PORT=23000 CI=true SHELL=/bin/bash LANG=C.UTF-8
CMD ["/opt/sim/agent-entry.sh"]
