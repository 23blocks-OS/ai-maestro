# AI Maestro (headless) for the remote-agent simulation: tools only. The source is mounted read-only at /app and
# its Linux node_modules live in one labelled named volume (run.sh), so no repo or node_modules is baked in.
FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends tmux procps python3 build-essential jq curl ca-certificates git \
 && rm -rf /var/lib/apt/lists/*
LABEL aim-sim=1
WORKDIR /app
# Its own HOME: its registry, vault and AMP folders live only in this container
ENV HOME=/home/sim MAESTRO_MODE=headless NODE_ENV=production AIM_VAULT_BACKEND=file PORT=23000 NEXT_TELEMETRY_DISABLED=1
RUN mkdir -p /home/sim
EXPOSE 23000
CMD ["node_modules/.bin/tsx", "server.mjs"]
