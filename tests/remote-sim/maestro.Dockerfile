# AI Maestro (headless) for the remote-agent simulation. Build context: the repository root.
FROM node:24-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends tmux procps python3 build-essential jq && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json yarn.lock ./
COPY scripts/postinstall-node-pty.js scripts/
RUN yarn install --frozen-lockfile --network-timeout 600000 && yarn cache clean
COPY . .
# Its own HOME: its registry, vault and AMP folders live only in this container
ENV HOME=/home/sim MAESTRO_MODE=headless NODE_ENV=production AIM_VAULT_BACKEND=file PORT=23000
RUN mkdir -p /home/sim
EXPOSE 23000
CMD ["npx", "tsx", "server.mjs"]
