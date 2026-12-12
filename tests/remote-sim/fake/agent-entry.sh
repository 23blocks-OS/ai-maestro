#!/bin/bash
# Runs agent-server.js again whenever it exits, with the env in ~/sim.env (read at each start), so a test can
# rotate tokens and restart only the agent server while the program keeps running in tmux.
# The driver writes ~/sim.env (tokens, keys) after the container starts: wait for it
while [ ! -f "$HOME/sim.env" ]; do sleep 0.5; done
while true; do
  if [ -f "$HOME/sim.env" ]; then set -a; . "$HOME/sim.env"; set +a; fi
  echo "[sim] starting agent-server (start $(date -u +%FT%TZ))"
  node /app/agent-server.js
  echo "[sim] agent-server exited ($?)"
  sleep 1
done
