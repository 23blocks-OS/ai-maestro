#!/bin/bash
# The remote-agent simulation in one command (README.md). Everything it makes carries the label aim-sim=1 or a name
# aim-sim-*, and `run.sh clean` removes only those.
#
#   tests/remote-sim/run.sh               build, start, run every scenario, leave it running
#   tests/remote-sim/run.sh s2 s6         the same, only those scenarios
#   tests/remote-sim/run.sh clean         remove the sim's containers, network, volume and images
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$PWD
MIN_FREE_GB=${MIN_FREE_GB:-25}

disk_guard() {
  local free
  free=$(df -g "${DISK_PATH:-/System/Volumes/Data}" 2>/dev/null | awk 'NR==2{print $4}') || free=$(df -BG / | awk 'NR==2{gsub("G","",$4); print $4}')
  echo "[sim] disk free: ${free} GB"
  if [ "${free:-0}" -lt "$MIN_FREE_GB" ]; then echo "[sim] STOP: less than ${MIN_FREE_GB} GB free" >&2; exit 3; fi
}

clean() {
  docker rm -f aim-sim-agent-1 aim-sim-maestro aim-sim-install >/dev/null 2>&1 || true
  docker network rm aim-sim-net >/dev/null 2>&1 || true
  docker volume ls -q --filter label=aim-sim=1 | xargs -r docker volume rm >/dev/null
  docker rmi aim-sim-agent:latest aim-sim-maestro:latest >/dev/null 2>&1 || true
  # Images a rebuild left untagged
  docker images -aq --filter label=aim-sim=1 --filter dangling=true | sort -u | xargs -r docker rmi >/dev/null 2>&1 || true
  rm -f tests/remote-sim/out/state.json tests/remote-sim/out/sender.json
  echo "[sim] cleaned"
}
if [ "${1:-}" = clean ]; then clean; exit 0; fi

disk_guard
docker build -q -t aim-sim-maestro:latest - < tests/remote-sim/maestro.Dockerfile >/dev/null
docker build -q -t aim-sim-agent:latest -f tests/remote-sim/agent.Dockerfile . >/dev/null
disk_guard

# Linux node_modules for the headless server: one labelled volume, never baked into an image
mkdir -p node_modules logs tests/remote-sim/out
if ! docker volume inspect aim-sim-node-modules >/dev/null 2>&1; then
  docker volume create --label aim-sim=1 aim-sim-node-modules >/dev/null
  docker volume create --label aim-sim=1 aim-sim-yarn-cache >/dev/null
  docker run -d --name aim-sim-install --label aim-sim=1 -v "$ROOT":/app:ro -v aim-sim-node-modules:/app/node_modules \
    -v aim-sim-yarn-cache:/ycache -w /app aim-sim-maestro:latest \
    yarn install --frozen-lockfile --ignore-optional --production=false --cache-folder /ycache --network-timeout 600000 >/dev/null
  while [ "$(docker inspect -f '{{.State.Running}}' aim-sim-install)" = true ]; do
    sleep 15
    if ! disk_guard >/dev/null; then docker kill aim-sim-install >/dev/null; echo "[sim] STOP: disk" >&2; exit 3; fi
  done
  code=$(docker inspect -f '{{.State.ExitCode}}' aim-sim-install); docker rm aim-sim-install >/dev/null
  docker volume rm aim-sim-yarn-cache >/dev/null
  [ "$code" = 0 ] || { echo "[sim] yarn install failed ($code)" >&2; exit 1; }
fi
echo "[sim] node_modules volume: $(docker run --rm -v aim-sim-node-modules:/nm aim-sim-maestro:latest du -sh /nm | cut -f1)"

# A fresh pair each run: the maestro's HOME (registry, file vault, AMP) lives only in its container
docker rm -f aim-sim-agent-1 aim-sim-maestro >/dev/null 2>&1 || true
rm -f tests/remote-sim/out/state.json tests/remote-sim/out/sender.json tests/remote-sim/out/result-*.json
docker network inspect aim-sim-net >/dev/null 2>&1 || docker network create --label aim-sim=1 --subnet 10.239.0.0/24 aim-sim-net >/dev/null
docker run -d --name aim-sim-maestro --label aim-sim=1 --network aim-sim-net --ip 10.239.0.10 -p 127.0.0.1:23900:23000 \
  -v "$ROOT":/app:ro -v aim-sim-node-modules:/app/node_modules --tmpfs /app/logs aim-sim-maestro:latest \
  sh -c 'mkdir -p $HOME/.aimaestro && echo "{\"organization\":\"acme\",\"hosts\":[]}" > $HOME/.aimaestro/hosts.json && exec node_modules/.bin/tsx server.mjs' >/dev/null
docker run -d --name aim-sim-agent-1 --label aim-sim=1 --network aim-sim-net --ip 10.239.0.20 aim-sim-agent:latest >/dev/null
for _ in $(seq 1 60); do curl -sf -m 2 http://127.0.0.1:23900/api/sessions >/dev/null && break; sleep 2; done
curl -sf -m 2 http://127.0.0.1:23900/api/sessions >/dev/null || { docker logs aim-sim-maestro | tail -30; exit 1; }

node tests/remote-sim/driver.mjs "$@"
disk_guard
echo "[sim] left running; tests/remote-sim/run.sh clean removes it"
