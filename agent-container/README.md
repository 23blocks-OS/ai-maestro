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
docker build -t aimaestro-agent .

# Run it locally (one random token per agent)
export AGENT_TOKEN="$(openssl rand -hex 32)"
docker run -d \
  --name my-agent \
  -p 23000:23000 \
  -v $(pwd)/workspace:/workspace \
  -e AGENT_ID=test-agent \
  -e TMUX_SESSION_NAME=test-session \
  -e AGENT_TOKEN \
  aimaestro-agent

# Check it's running (the token is required on every route except /healthz)
curl http://localhost:23000/healthz
curl -H "Authorization: Bearer $AGENT_TOKEN" http://localhost:23000/health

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
  aimaestro-agent
```

Agent can now:
- Clone repos: `git clone https://github.com/your-org/repo.git`
- Commit changes: `git commit -m "message"`
- Push to GitHub: `git push` (automatically authenticated!)

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `AGENT_ID` | random | The agent's id in the host's registry |
| `AGENT_TOKEN` | - | Bearer token the host presents on every request and on the `/term` upgrade. Without it (or `AGENT_TOKEN_FILE`) the server binds `127.0.0.1` only |
| `AGENT_TOKEN_FILE` | - | File holding the token (first line), used when `AGENT_TOKEN` is not set |
| `TMUX_SESSION_NAME` | `agent-session` | Name of tmux session |
| `WORKSPACE` | `/workspace` | Working directory for agent |
| `AGENT_PORT` | `23000` | HTTP and WebSocket port |
| `AI_TOOL` | - | Program to start in the session at boot (empty = shell only) |
| `AIMAESTRO_HOST_URL` | - | The host's URL, for the heartbeat. Empty disables the heartbeat |
| `AIMAESTRO_HOST_TOKEN` | - | Bearer the heartbeat sends to the host |
| `AMP_DIR` | `~/.agent-messaging/agents/<AGENT_ID>` | The agent's AMP folder; `/api/messages` writes into `messages/inbox/` |
| `ANTHROPIC_API_KEY` | - | Claude API key (required) |
| `GITHUB_TOKEN` | - | GitHub Personal Access Token for git push (recommended) |
| `GIT_USER_NAME` | `AI Maestro Agent` | Git commit author name |
| `GIT_USER_EMAIL` | `agent@23blocks.com` | Git commit author email |

## Security

Every route and the `/term` WebSocket upgrade require `Authorization: Bearer <AGENT_TOKEN>`, compared in constant time; anything else gets `401`. The one open route is `GET /healthz`, which returns `{"ok":true}` and nothing else. The server binds `0.0.0.0` only when a token is configured; without one it binds `127.0.0.1` and logs a warning, so a container started without a token is not reachable through a published port. Give each agent its own random token (for example `openssl rand -hex 32`), pass it through a secret or `AGENT_TOKEN_FILE`, and put TLS in front of the port when it crosses a network you do not control.

## HTTP API

All JSON. All routes except `/healthz` need the bearer.

| Route | Does |
|-------|------|
| `GET /healthz` | `{"ok":true}`, open |
| `GET /health` | `{status, agentId, version, session: {exists}, program: {name, running}}` |
| `GET /term` | Terminal WebSocket (node-pty bridge to tmux) |
| `POST /api/input` | `{text, enter=true, literal=true}`: tmux send-keys into the session |
| `GET /api/capture?lines=200` | `{text}`: the pane's last lines |
| `GET /api/status` | `{session, program, running, lastActivity}` |
| `POST /api/wake` | `{program, args=[], cwd}`: create the session if missing and start the program (`claude`, `codex`, `gemini`, `grok`, `copilot`, `pi`, `opencode`, `openclaw`, `cursor`, `aider`, or `none` for a shell). `{started, program}` |
| `POST /api/hibernate` | Stop the program and the session. `{stopped}` |
| `POST /api/messages` | An AMP message; written atomically to `<AMP_DIR>/messages/inbox/<id>.json`, then the session is notified. `{delivered, id}` |
| `GET /api/transcripts` | `[{path, size, mtime}]` under `~/.claude/projects`, `~/.codex/sessions`, `~/.gemini` (paths relative to `$HOME`) |
| `GET /api/transcripts/file?path=<relative>` | The file's bytes, only inside those folders (max 50 MB) |

Tests: `npm install` in this folder, then `node --test agent-server.test.js`.

## Deploy to AWS

### Option 1: EC2

```bash
# Build and push to Docker Hub
docker build -t yourusername/aimaestro-agent .
docker push yourusername/aimaestro-agent

# On EC2 instance:
docker pull yourusername/aimaestro-agent
docker run -d \
  --name agent-1 \
  -p 23000:23000 \
  -v /opt/workspace:/workspace \
  -e AGENT_ID=aws-agent-1 \
  -e ANTHROPIC_API_KEY=your-key \
  yourusername/aimaestro-agent

# Connect from dashboard
# WebSocket URL: wss://your-ec2-ip:23000/term
```

### Option 2: ECS Fargate

```bash
# Push to ECR
aws ecr create-repository --repository-name aimaestro-agent
docker tag aimaestro-agent:latest 123456789.dkr.ecr.us-east-1.amazonaws.com/aimaestro-agent:latest
docker push 123456789.dkr.ecr.us-east-1.amazonaws.com/aimaestro-agent:latest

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
  aimaestro-agent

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
curl -H "Authorization: Bearer $AGENT_TOKEN" http://localhost:23000/health
```

A `401` means the token is missing or wrong. No answer at all through a published port can mean the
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
