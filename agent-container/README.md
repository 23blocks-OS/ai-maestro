# AI Maestro Agent Container

**Portable agent container that runs anywhere - your laptop, AWS, or any cloud.**

## What's Inside

- **tmux session** - Persistent terminal session
- **Claude Code CLI** - AI coding assistant
- **WebSocket server** - Accepts connections from AI Maestro dashboard
- **node-pty bridge** - Connects WebSocket ↔ tmux

## Quick Start (Local)

```bash
# Build the container
docker build -t ai-maestro-agent .

# Run it locally (one random token per agent)
export AGENT_TOKEN="$(openssl rand -hex 32)"
docker run -d \
  --name my-agent \
  -p 127.0.0.1:23000:23000 \
  -v $(pwd)/workspace:/workspace \
  -e AGENT_ID=test-agent \
  -e TMUX_SESSION_NAME=test-session \
  -e AGENT_TOKEN \
  ai-maestro-agent

# Check it's running
curl http://localhost:23000/health

# Connect from AI Maestro dashboard
# WebSocket URL: ws://localhost:23000/term
```

## Test WebSocket Connection

```bash
# Install wscat for testing
npm install -g wscat

# Connect to agent
wscat -H "Authorization: Bearer $AGENT_TOKEN" -c ws://localhost:23000/term

# Type commands and see output from tmux/Claude
```

## GitHub Authentication Setup

### 1. Create GitHub Personal Access Token

1. Go to: https://github.com/settings/tokens/new
2. Token name: "AI Maestro Agents"
3. Expiration: No expiration (or as needed)
4. Scopes:
   - ✅ `repo` (Full control of private repositories)
   - ✅ `workflow` (Update GitHub Action workflows)
5. Generate and copy the token (starts with `ghp_`)

### 2. Create .env file

```bash
cd agent-container
cp .env.example .env
# Edit .env and add your GITHUB_TOKEN
```

**IMPORTANT:** Never commit `.env` file! It's already in `.gitignore`.

### 3. Run container with token

```bash
docker run -d \
  --name my-agent \
  -p 23000:23000 \
  --env-file .env \
  ai-maestro-agent
```

Agent can now:
- Clone repos: `git clone https://github.com/your-org/repo.git`
- Commit changes: `git commit -m "message"`
- Push to GitHub: `git push` (automatically authenticated!)

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `AGENT_ID` | random | The agent's id (or name) in the host's registry |
| `AGENT_NAME` | name in `AMP_AGENT_ADDRESS` | The agent's name, given to its program as `AIM_AGENT_NAME` |
| `AGENT_TOKEN` | - | Bearer token required on every request from off loopback, including the `/term` upgrade. Without it (or `AGENT_TOKEN_FILE`) the server listens on `127.0.0.1` only |
| `AGENT_TOKEN_FILE` | - | File holding the token (first line), used when `AGENT_TOKEN` is not set. AI Maestro writes it to `~/.aimaestro/agents/<agent id>/agent-token` and mounts that folder |
| `TMUX_SESSION_NAME` | `agent-session` | Name of tmux session: `^[a-zA-Z0-9_-]+$`, not starting with `-`; checked at start |
| `TMUX_SOCKET` | - | The tmux server to use: a name (`tmux -L`) or a path (`tmux -S`). Empty is the default server. The tests run on a private one |
| `WORKSPACE` | `/workspace` | Working directory for agent |
| `AGENT_PORT` | `23000` | HTTP and WebSocket port |
| `AI_TOOL` | - | Program to start in the session at boot (empty = shell only) |
| `AIMAESTRO_HOST_URL` | - | The host's URL, for the heartbeat (which carries the agent's token). Empty disables the heartbeat |
| `AIMAESTRO_HOST_TOKEN` | - | A remote agent's heartbeat bearer, returned once by AI Maestro's create (`remoteTokens`). When set, the heartbeat sends it instead of `AGENT_TOKEN`, with a `report` of what Claude Code does now: `working`, `waiting`, `idle` (with `idleMs`), `signed_out` (no Claude in the pane) or `unknown` (any doubt) |
| `AIMAESTRO_MCP_TOKEN_DIR` | `~/.aimaestro/mcp-tokens` | The agent's MCP gateway tokens, placed by the platform: for each server name, `<name>` (the token, first line, 0600, a regular file, not a symlink) and `<name>.url` (the server's URL, first line). A wake's `mcp` list names the servers; a server is left out when its token file is missing or empty, or when `<name>.url` does not hold the wake's URL exactly, so a wake cannot send the token to another URL. A trailing CR is ignored. The start line reads the file (`AIM_MCP_<NAME>="$(head -n1 <file> \| tr -d '\r')"`), so the token is never typed. Claude Code gets `--mcp-config ~/.aimaestro/mcp/<agent id>/claude.json`, Codex `-c mcp_servers.<name>...` (docs/design/per-agent-mcp-config.md) |
| `AMP_DIR` | `~/.agent-messaging/agents/<AGENT_ID>` | The agent's AMP folder: its registration (the AMP key) and `messages/inbox/` |
| `AMP_PROVIDER` | - | Which registration in `AMP_DIR/registrations/` to pull with, when there are several |
| `AMP_PRIVATE_KEY_FILE`, `AMP_PUBLIC_KEY_FILE`, `AMP_API_KEY` or `AMP_API_KEY_FILE` | - | The agent's Ed25519 keypair (made by the machine driver) and its AMP API key (returned once by AI Maestro's create as `AMP_API_KEY`). At start, when `AMP_DIR` has no identity, the server installs them in `amp-init.sh`'s layout (all files 0600). It never overwrites an identity and never logs a key |
| `AMP_AGENT_ADDRESS` | - | The agent's AMP address (`name@tenant.aimaestro.local`), with the files above |
| `AMP_AGENT_ID` | - | The agent's id on the host, stored as `agent.id` and `providerAgentId` |
| `AIMAESTRO_MODULES_DIR` | `~/.aimaestro/modules` | Where an agent type's parts are installed in this machine (the Jarvis module, F162). Used only for a remote agent with a cerebellum |
| `AIMAESTRO_TRUSTED_ORIGINS` | - | Extra browser origins allowed on the `/term` upgrade, comma-separated (a reverse proxy), as in AI Maestro |
| `ANTHROPIC_API_KEY` | - | Claude API key (required) |
| `GITHUB_TOKEN` | - | GitHub Personal Access Token for git push (recommended) |
| `GIT_USER_NAME` | `AI Maestro Agent` | Git commit author name |
| `GIT_USER_EMAIL` | `agent@23blocks.com` | Git commit author email |

## Security

The agent server follows AI Maestro's access model (F058, `lib/access-token.mjs`): the network is the trust boundary, so a request from loopback needs no token, and every other request, including the `/term` WebSocket upgrade, must carry `Authorization: Bearer <AGENT_TOKEN>`, compared in constant time; otherwise `401`. The server listens beyond loopback only when a token is configured; without one it listens on `127.0.0.1` and logs a warning. A browser page from another site is refused on the upgrade (`lib/origin-guard.mjs`). `GET /health` is open and answers `{"status":"ok"}` and nothing else. AI Maestro creates one random token per container agent, publishes the port on `127.0.0.1` only, and presents the token when it opens the terminal. If you run the image yourself, give each agent its own random token (`openssl rand -hex 32`) and put TLS in front of the port when it crosses a network you do not control.

## HTTP API

JSON in and out. `GET /health` is open; everything else needs the token off loopback.

| Route | Does |
|-------|------|
| `GET /health` | `{"status":"ok"}` |
| `GET /term` | Terminal WebSocket (node-pty bridge to tmux) |
| `POST /api/input` | `{text, enter=true, literal=true, repeat=1}`: tmux send-keys into the session; `repeat` (1 to 200) sends the keys that many times in one call, for example `{text:'BSpace', literal:false, repeat:n}`. A literal text is typed after `--` with a trailing `;` sent as hex; a non-literal text must be one tmux key name |
| `GET /api/capture?lines=200` | `{text}`: the pane's last lines; `&escapes=1` keeps the colours (tmux `-e`), so the host can tell Claude Code's dim placeholder from typed text |
| `GET /api/status` | `{agentId, session, program, running, lastActivity, restart, features}`; `features` is `['wake-env', 'wake-identity', 'chat-state', 'transcript-from', 'restart-status', 'mcp-config', 'forward']`, plus `parts` when the cerebellum is loaded (F162): the wake takes `env` and `continue` and sets the identity (F159); the two routes below for the chat exist (F160); `restart` is there (F157). `restart` is `{watching, program, state, dueInMs?, typedMsAgo?}` (`typedMsAgo`: how long since a person typed in `/term`; the host's MCP restart waits for a quiet pane): `program` is the saved program's name only (never its args or env), `state` is `none` (nothing saved), `idle`, `running`, `due` (with `dueInMs`), `held-person` (a person typed in `/term` or another tmux client is attached) or `held-unknown` (`tmux list-clients` failed). Each change of the restart watcher's decision is also one `F157:` line in the agent server's log. `mcp: {omitted: [{name, reason}]}` (also in the wake's answer): the MCP servers the last start left out, `reason` `token` (no token file) or `url` (`<name>.url` names another URL); the host's agent card shows it |
| `POST /api/wake` | `{program, args=[], cwd, env={}, continue=false}`: create the session if missing and start the program (`claude`, `codex`, `gemini`, `grok`, `copilot`, `pi`, `opencode`, `openclaw`, `cursor`, `aider`, or `none` for a shell). `args`: single-line strings, at most 64 and 4 KB in all. `env`: only `CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN` (any other name is a 400); never a secret. `continue`: Claude Code gets `--continue` when its folder (the `cwd`, else the pane's) has a conversation in `CLAUDE_CONFIG_DIR` (default `~/.claude`), unless its args already continue; a restart after a quick exit starts fresh. An arg starting with `~/` keeps the `~` unquoted, so the shell expands it. The program always gets `AMP_DIR`, `AIM_AGENT_NAME` and `AIM_AGENT_ID` from this server's own configuration, never from the request. `{started, program}` |
| `POST /api/hibernate` | Stop the program and the session, and forget the program (it is not started again). `{stopped}` |
| `GET /api/transcripts` | `[{path, size, mtime}]` under `~/.claude/projects`, `~/.codex/sessions`, `~/.gemini/tmp` (paths relative to `$HOME`; `~/.gemini` itself holds credentials and is not served) |
| `GET /api/transcripts/file?path=<relative>` | The file's bytes, only inside those folders (max 50 MB) |
| `GET /api/transcripts/file?path=<relative>&from=<byte>` | The bytes from that offset on (at most 8 MB per read), with `X-File-Size`; `from` is 0 to 15 digits, past the end gives an empty body (F160) |
| `GET /api/chat-state` | The hook's state file that the Claude in the pane wrote (the one the heartbeat report reads), else `{}` (F160) |
| `* /api/agents/<this agent's id>/{devices,memory,search,tasks,board,canvas}[/...]` | From this machine only (loopback): forwarded to `AIMAESTRO_HOST_URL` with the heartbeat's bearer, so the agent's skills reach its host without the bearer in the pane. Bodies up to 8 MB. A `camera.snapshot` answer names a copy of the picture in `~/.aimaestro/device-media/`. The start line sets `AIMAESTRO_API` and `AIMAESTRO_API_BASE` to this server (F162) |
| `POST /api/parts/turn` | `{deviceKey, deviceName, text, source?, via?, person?, note?, fallbackId?}`: a person's words for the agent's cerebellum here; `{taken}`. False: the host delivers them its usual way (F162) |
| `POST /api/parts/ensure` | Start the cerebellum now (someone is about to talk); `{ok}` |

## A Jarvis agent in this machine (F162)

The agent's cerebellum runs here, beside its session, with no AI Maestro in the machine (docs/design/remote-jarvis-agents.md). The image builder adds:

- `@anthropic-ai/claude-agent-sdk` and `zod` in this folder's `node_modules`, at the versions AI Maestro's `package.json` pins (`npm install --no-save`).
- The Jarvis module (private) as a folder under `AIMAESTRO_MODULES_DIR`, with its `aimaestro-module.json`.
- `aim-secret` with `AIM_VAULT_BACKEND=file` (a machine has no keychain).
- What the agent's own skills need (for example Xvfb, cron, uv).

The agent server loads the module when the host says the agent is a Jarvis agent with a cerebellum, through the same `createParts(host)` contract a host uses (`lib/parts-host.mjs`). The cerebellum runs on this machine's login; its voice, devices, calls, status and chat lines go to the managing host (`POST /api/agents/<id>/parts`, with `AIMAESTRO_HOST_TOKEN`). `/api/status` lists `parts` in `features` once it is loaded.

## Messages

The program starts again (F157). Wake (and the start-up's `AI_TOOL`) saves the program, its args, its `cwd`, its `env` and `continue`, and nothing else (no identity, no secret, no conversation id), to `~/.aimaestro/agent-program.json` (written atomically), so a restarted agent server still knows it. On each heartbeat, and on its own timer while a restart is due, the server reads the pane: at a bare shell it types the same line `/api/wake` types (`cd <cwd> && env -u CI -u CLAUDECODE -u <tokens> AMP_DIR=... AIM_AGENT_NAME=... AIM_AGENT_ID=... <env> <program> <args>`, one function builds both) through the same lock, after 5 s, 30 s, 2 min, then every 10 min; a run of 5 minutes resets the back-off. After three starts in a row that are gone at the first look, the pane shows one line, for example `Codex is not connected for this agent. The owner connects it in Settings.`, and the program is tried again only at the slow step. A pane that runs a program is never typed into, and a wake in progress is left alone. Hibernate and a wake with `none` forget the program.

Messages arrive through AMP, not through a route of this server. Every 60 s, after the heartbeat, after every successful `/api/wake` (at once, or 5 s after it typed a program's start line), and at once when the machine resumes from a suspend (the heartbeat follows the wall clock), the server pulls `GET /api/v1/messages/pending` from `AIMAESTRO_HOST_URL` with the agent's own AMP key (from its registration in `AMP_DIR/registrations/`), writes each message to `AMP_DIR/messages/inbox/<sender>/<id>.json` the way AI Maestro's inbox writer does (so `amp-inbox.sh` reads it), types the same notification line a local agent gets into the session, and then acknowledges with `POST /api/v1/messages/pending/ack`. A message written but not acknowledged comes back on the next pull and is recognised by its file. The trust is the host's record: `verification.trust`, and `untrusted` when an entry has no record (a remote agent's entries always carry one). Operator authority only when the entry's top-level `operator` is `true`. The relay entry's `verification` is stored as `local.verification` and the top-level `security` is built from it, as for a local delivery. The body of anything not verified reaches the pane inside the same `<external-content>` wrapper a local agent gets. The notification line carries no control byte (C0, DEL, C1). Before typing, the server reads the pane: when a permission or choice menu is on screen, or a turn is in progress (`esc to interrupt`), the notice waits for the next cycle (the message is already in the inbox and acknowledged). Notifications and `/api/input`/`/api/wake` share one lock, so nothing lands between a caller's text and its Enter. One pull runs at a time: a wake during a pull joins it. A pending entry with an unsafe id or sender is acknowledged without being written, so it cannot stall the queue.

**The loopback allowance and forwarders.** Inside the container, a request from loopback with no proxy header (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`) needs no token. A forwarder that dials the server again from inside the container's network namespace and drops those headers therefore bypasses the token: `kubectl port-forward`, `docker exec ... curl`, a sidecar that strips headers. Treat access to the container's namespace as access to the agent.

**The token file and the container user.** AI Maestro writes the token file as the user it runs as, mode 0600. The container reads it as its `claude` user (uid 1000). A host running as root gives the file to uid 1000. Any other host must run as uid 1000, the same condition the other mounts in the agent's folder already need (the container writes its AMP keys there). On a mismatch the agent server cannot read the token and does not start, rather than running open. On macOS, Docker Desktop's file sharing maps the owner, so this does not arise.

**AWS cloud deploys (EC2 and ECS) are disabled until a follow-up.** The Terraform paths in `infrastructure/terraform/aws-agent` and `aws-agent-ecs` do not pass a token yet, so the agent server listens on loopback only and the instance does not answer. The EC2 path ships `lib/` beside `agent-server.js`, so the server starts. The follow-up adds a per-agent token, the Host/Origin settings and the load balancer path.

`lib/access-token.mjs` and `lib/origin-guard.mjs` in this folder are copies of the repository's files, because the image is built from this folder; `tests/agent-container-libs.test.ts` fails when they drift. Tests: `npm install` here, then `node --test agent-server.test.js agent-server-api.test.js`.

## Deploy to AWS

> **Off for now.** Since 0.107.84, AWS deploys (EC2, ECS) are disabled until a follow-up gives each agent its own token. The steps below stay for when they return. See the [changelog](../CHANGELOG.md).

### Option 1: EC2

```bash
# Build and push to Docker Hub
docker build -t yourusername/ai-maestro-agent .
docker push yourusername/ai-maestro-agent

# On EC2 instance:
docker pull yourusername/ai-maestro-agent
docker run -d \
  --name agent-1 \
  -p 23000:23000 \
  -v /opt/workspace:/workspace \
  -e AGENT_ID=aws-agent-1 \
  -e ANTHROPIC_API_KEY=your-key \
  yourusername/ai-maestro-agent

# Connect from dashboard
# WebSocket URL: wss://your-ec2-ip:23000/term
```

### Option 2: ECS Fargate

```bash
# Push to ECR
aws ecr create-repository --repository-name ai-maestro-agent
docker tag ai-maestro-agent:latest 123456789.dkr.ecr.us-east-1.amazonaws.com/ai-maestro-agent:latest
docker push 123456789.dkr.ecr.us-east-1.amazonaws.com/ai-maestro-agent:latest

# Create ECS task definition (see ecs-task-definition.json)
# Deploy via ECS service

# Connect from dashboard
# WebSocket URL: wss://agent.aimaestro.com/term (via ALB)
```

## Architecture

```
Browser (AI Maestro Dashboard)
    ↓ WebSocket
agent-server.js (this container)
    ↓ node-pty
tmux session
    ↓
Claude Code CLI
```

**Same container, different locations:**
- Local: `ws://localhost:23000/term`
- AWS: `wss://agent.cloud.com/term`
- Your friend's server: `wss://their-server.com:23000/term`

## Development

```bash
# Run with live code reload
docker run -it --rm \
  -p 23000:23000 \
  -v $(pwd)/agent-server.js:/app/agent-server.js \
  -v $(pwd)/workspace:/workspace \
  ai-maestro-agent

# View logs
docker logs -f my-agent

# Exec into container
docker exec -it my-agent /bin/zsh

# Attach to tmux session directly
docker exec -it my-agent tmux attach-session -t agent-session
```

## Troubleshooting

### Container exits immediately

Check logs:
```bash
docker logs my-agent
```

Common issues:
- Missing `ANTHROPIC_API_KEY`
- Port 23000 already in use
- Insufficient memory

### Can't connect via WebSocket

1. Check container is running:
```bash
docker ps | grep my-agent
```

2. Check health endpoint:
```bash
curl http://localhost:23000/health
```

A `401` on `/term` means the token is missing or wrong. No answer at all through a published port can mean the
container started without `AGENT_TOKEN`, so the server bound `127.0.0.1` only (see its log).

3. Check port mapping:
```bash
docker port my-agent
```

### tmux session not found

Exec into container and check:
```bash
docker exec -it my-agent tmux list-sessions
```

If missing, create manually:
```bash
docker exec -it my-agent tmux new-session -d -s agent-session
```

## Production Considerations

1. **Persistent Storage**: Mount volume for `/workspace` to persist agent work
2. **Secrets**: Use Docker secrets or AWS Secrets Manager for `ANTHROPIC_API_KEY`
3. **Resource Limits**: Set CPU/memory limits
4. **Restart Policy**: Use `--restart unless-stopped`
5. **Monitoring**: Add Prometheus metrics endpoint
6. **Logging**: Forward logs to CloudWatch/Elasticsearch

## Next Steps

1. ✅ Build and run locally
2. ✅ Connect AI Maestro dashboard to `ws://localhost:23000/term`
3. ✅ Verify you can control tmux/Claude through dashboard
4. 🎯 Deploy to AWS EC2
5. 🎯 Update dashboard URL to cloud instance
6. 🎯 Scale to multiple agents

## Cost Estimates

**Local**: Free (runs on your machine)

**AWS EC2** (t3.medium):
- Instance: $30/month
- Storage: $8/month (100GB)
- Data transfer: ~$1/month
- **Total: ~$39/agent/month**

**AWS ECS Fargate** (1 vCPU, 2GB):
- Compute: $29/month
- Data transfer: ~$1/month
- **Total: ~$30/agent/month**

**Shared EC2** (t3.large, 4 agents):
- Instance: $60/month ÷ 4 = $15/agent
- Storage: $2/agent
- **Total: ~$17/agent/month**
