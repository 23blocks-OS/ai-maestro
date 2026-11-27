# AI Maestro: Core Concepts

Understanding AI Maestro's architecture will help you maximize its potential for managing distributed AI coding agents.

## Table of Contents

- [What is AI Maestro?](#what-is-ai-maestro)
- [Localhost vs Remote Hosts](#localhost-vs-remote-hosts)
- [The Peer Mesh Network](#the-peer-mesh-network)
- [Agents and tmux Sessions](#agents-and-tmux-sessions)
- [Agent Ownership](#agent-ownership)
- [Security Model](#security-model)

---

## What is AI Maestro?

AI Maestro is a **browser-based dashboard** for managing multiple AI coding agents across one or more machines. Think of it as a "mission control" for your AI coding workforce.

### The Problem It Solves

When working with Claude Code, you might:
- Run multiple AI agents simultaneously (frontend, backend, testing, documentation)
- Want to organize agents by project or purpose
- Need to check on agent progress without switching tmux windows
- Want to manage agents across different machines (local MacBook, remote Mac Mini, cloud servers)

AI Maestro centralizes all of this in one clean web interface accessible from any connected node.

---

## Localhost vs Remote Hosts

Understanding the difference between localhost and remote hosts is crucial to leveraging AI Maestro's power.

### Localhost (Local Host)

**Localhost** means "this computer" - the machine where AI Maestro is currently running.

**Characteristics:**
- ✅ Always available (you're running on it)
- ✅ No network required
- ✅ Fastest performance (no network latency)
- ✅ Most secure (no network exposure)
- ⚠️ Limited to this machine's resources (CPU, RAM, GPU)

**Example:**
```
Your MacBook Pro running AI Maestro
  └─ Local agents: frontend-app, backend-api, docs-writer
```

**When to use:**
- Single-machine development
- Maximum security needs
- Getting started with AI Maestro
- Limited network access scenarios

### Remote Host (Peer)

A **remote host** is another computer running AI Maestro that is connected to your mesh network.

**Characteristics:**
- ✅ Distributes workload across multiple machines
- ✅ Leverage different machine capabilities (Mac Mini for iOS builds, Linux server for Docker)
- ✅ Scale horizontally (add more machines as needed)
- ✅ Access dashboard from any connected peer
- ⚠️ Requires network connectivity
- ⚠️ Requires AI Maestro installed on each machine

**Example:**
```
Peer Mesh Network (All Connected as Equals)
  ├─ MacBook Pro → project-manager, code-reviewer
  ├─ Mac Mini → ios-build-agent, ui-tester
  └─ Cloud Server → database-migrations, deployment-agent

Access from any node - all see the same agents!
```

**When to use:**
- Resource-intensive tasks (building large projects, running multiple LLMs)
- Machine-specific requirements (Mac for iOS, Linux for Docker)
- Team environments (share powerful machines)
- Cost optimization (cheap cloud VMs for background tasks)

---

## The Peer Mesh Network

AI Maestro uses a **peer mesh architecture** - all instances are equals, there's no central server.

### Decentralized Design

Every AI Maestro instance is both a participant and a potential access point in the mesh.

**Key Principles:**
- **No hierarchy** - Every node can discover and connect to other nodes
- **Bidirectional sync** - Add a peer once, both sides auto-discover each other
- **Eventually consistent** - All nodes converge to the same peer list
- **Access anywhere** - Open the dashboard from any connected node

**Analogy:** Like BitTorrent or a decentralized network - no single point of failure.

### How Peers Communicate

```
┌─────────────────────────────────────────────────────────────────┐
│  Your Browser (any node at :23000)                              │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │ Agent List                      Terminal View            │   │
│  │ ┌───────────────────┐          ┌────────────────────┐   │   │
│  │ │ MACBOOK-PRO       │          │ $ claude            │   │   │
│  │ │ ├─ project-mgr ●  │          │ > analyzing code... │   │   │
│  │ │ └─ code-review ●  │          │                     │   │   │
│  │ │                   │          │                     │   │   │
│  │ │ MAC-MINI          │          └────────────────────┘   │   │
│  │ │ ├─ ios-build ●    │                                    │   │
│  │ │ └─ ui-test ●      │                                    │   │
│  │ └───────────────────┘                                    │   │
│  └─────────────────────────────────────────────────────────┘   │
└──────────────────────────┬──────────────────────────────────────┘
                           │ WebSocket
                           ▼
            ┌──────────────────────────────┐
            │  Node A (MacBook Pro)        │
            │  Port 23000                  │
            │                              │
            │  ┌────────────────────────┐  │
            │  │ WebSocket Router       │  │
            │  │ - Local sessions       │  │
            │  │ - Proxy peer sessions  │  │
            │  └────────────────────────┘  │
            └──────┬────────────────┬──────┘
                   │                │
         ┌─────────▼─────┐   ┌─────▼──────────┐
         │ Local tmux    │   │ Peer Proxy     │
         │ sessions      │   │ (Mac Mini)     │
         └───────────────┘   └────────┬───────┘
                                      │ HTTP/WebSocket
                                      │ (Tailscale VPN)
                             ┌────────▼──────────┐
                             │ Node B (Mac Mini) │
                             │ Port 23000        │
                             │                   │
                             │ ┌───────────────┐ │
                             │ │ tmux sessions │ │
                             │ │ - ios-build   │ │
                             │ │ - ui-test     │ │
                             │ └───────────────┘ │
                             └───────────────────┘
```

**Flow for Local Session:**
1. Browser connects via WebSocket to the node
2. Node creates PTY directly to local tmux
3. Terminal I/O flows: Browser ↔ Node ↔ Local tmux

**Flow for Remote Peer Session:**
1. Browser connects via WebSocket to current node
2. Node creates WebSocket to peer node
3. Peer creates PTY to its local tmux
4. Terminal I/O flows: Browser ↔ Node A ↔ Node B ↔ Remote tmux

**Key Benefit:** From the browser's perspective, all agents look the same - it doesn't care where they're running!

### Automatic Peer Discovery

When you add a peer from any node:

```
Node A adds Node B
  │
  ├─► Node A calls: POST /api/hosts/register-peer to Node B
  │   (tells Node B about Node A)
  │
  ├─► Node A calls: POST /api/hosts/exchange-peers with Node B
  │   (shares peer lists)
  │
  └─► Both nodes now know about each other!
      New peers propagate to all connected nodes.
```

**You only add once** - the mesh takes care of the rest.

---

## Agents and tmux Sessions

### What is an Agent?

An **agent** is an identity plus a type. You create it and manage it in AI Maestro.

- The **identity** is the agent itself: its name, its working directory, its memory, its inbox, its keys and its AMP address. Its record, with the type, is in the agent registry, `~/.aimaestro/agents/registry.json`.
- The **type** says what the agent is made of. See [Agent types](#agent-types) below.

A **session** is where the agent's program runs (Claude Code, Codex, Grok Build or another program). A session is optional. An agent can exist without one, for example a hibernated agent or an agent that only answers questions about documents.

**Agent anatomy:**
```
Agent: acme-shop-backend
  ├─ Identity: name, keys, AMP address, memory, notes
  ├─ Working directory: ~/projects/acme-shop/backend
  ├─ Type: simple | lola | jarvis   (no type means simple)
  └─ Session (optional): a tmux session that runs the agent's program
```

### Agent types

AI Maestro is the container and orchestrator for agents. With the open protocols (AMP messaging, AID identity, ADP devices, AFP files, Agent Actions pages) it is the common framework that agents run on. The protocols are open, so another container can implement them too. Simple and Lola agents need only the protocols; a Jarvis agent's parts run inside AI Maestro today.

Every agent has a type. A type is skills plus composition:

- **Skills** shape how the agent's one session works.
- **Composition** adds parts that run beside the session, on their own models, coordinated with it.

| Type | Made of | What it is |
|------|---------|------------|
| **Simple** | One session | One session running any program (Claude Code, Codex, Grok Build, ...). The default. An agent with no type is simple. |
| **Lola** | Skills only | One session on the open [lolabot framework](https://github.com/23blocks-OS/lolabot): a brain folder, memory and working habits. |
| **Jarvis** | Skills plus composition | The session plus a cerebellum, a fast voice part that talks, looks and listens at the agent's devices and hands real work to the main session. Its parts come from a private module. A host without the module runs Jarvis agents through their main session. |

A Jarvis agent is still one agent. Its parts have no identity of their own.

**Where to set it:** the agent profile and the create wizard. Turn on Settings, Experiments, "Jarvis agent support" first. The type is saved with the agent and moves with it between hosts.

**Planned (F133):** your own types, defined in a git repo that follows a few rules. A type can build on another type. Example: an "Acme Voice" type that builds on Jarvis with its own prompts.

### Hierarchical Organization

AI Maestro automatically organizes agents using a 3-level hierarchy based on naming:

**Format:** `level1-level2-agentName`

**Example:**
```
customers-zoom-backend
  └─ Level 1: "customers"     (top-level category)
  └─ Level 2: "zoom"          (subcategory/project)
  └─ Agent: "backend"         (specific agent)
```

**Benefits:**
- Visual grouping in sidebar (collapsible folders)
- Color-coded categories (auto-assigned)
- Easy filtering by project or client
- Scalable to hundreds of agents

### Agent vs tmux Session

**Important distinction:**
- **Agent** = What you create and manage: an identity plus a type.
- **tmux session** = Where the agent's program runs. It is optional.

When you create an agent with a program, AI Maestro creates a tmux session for it. AI Maestro finds sessions and links them to agents in the registry, not the other way round. The agent is what matters to you.

---

## Agent Ownership

This is the design decision that separates AI Maestro from every other agent tool, and it is worth understanding before you organize your fleet.

### An agent owns things

In AI Maestro an agent is not a worker you hand a task to and dispose of. It is closer to an **employee**: it has a name, a face, a persistent memory, an inbox — and it **owns** something. A product. A repository. A process. A customer. Its memory and its code graph are indexed against what it owns, which is precisely why it gets more useful the longer it works on it.

That is the whole thesis. You are not running a task queue. You are staffing a company.

### Agents do not share a working copy

Because agents own things, **two agents do not share one checkout**. If two agents need the same repository, each one clones it into its own working directory, works on its own branch, and integrates through git the way any two engineers on a team would — push, pull request, review, merge.

This is not a limitation we are working around. It is the only model that survives the thing AI Maestro is actually for:

> **Your agents are on different machines.**

A shared working directory requires a shared filesystem. Git worktrees — the isolation primitive used by the single-machine, parallel-agent IDEs — are a set of working directories backed by **one `.git` object store on one disk**. They cannot span hosts. The moment your backend agent lives on a Linux box and your iOS agent lives on a Mac, worktrees stop being an option and a clone is the only thing that works.

The product already assumes this. Transfer an agent to another host and AI Maestro clones its repositories to the same paths on the destination, because an agent's repos travel with the agent.

### "But I want five agents on one repo"

Two different wishes hide inside that sentence, and they have different answers.

**"Five agents, each owning a different part of the system."** This is the AI Maestro case. Give each one its own clone. Backend owns the API, frontend owns the web app, infra owns the Terraform — even in a monorepo. They coordinate over AMP and integrate through pull requests. It is how human teams work, and it scales past one machine.

**"Five agents attempting the same task so I can pick the best diff."** This is a genuinely different workflow — disposable, single-machine, fan-out-and-compare — and tools like Orca, Paseo, Superset and Conductor are built specifically for it, on git worktrees. If that is what you need today, use one of them. We would rather say so than pretend a clone is the same thing.

### Practical notes

- **Large repositories:** cloning 80 agents' worth of a monorepo is real disk. Use `git clone --filter=blob:none` (blobless) or `--reference /path/to/local/mirror` to share objects with an existing local copy.
- **Worktrees inside an agent are fine.** An agent that owns a repo can absolutely use `git worktree` in its own clone for a scratch branch or a hotfix without stashing. Worktrees are a useful tool *within* an agent; they are just not how AI Maestro isolates agents *from each other*.
- **Repos are discovered, not configured.** Point an agent at a directory and AI Maestro reads its git remote and branch automatically.

---

## Security Model

Understanding AI Maestro's security model helps you deploy it safely.

### Localhost-Only Mode (Default)

**Configuration:**
```javascript
// server.mjs
server.listen(23000, '0.0.0.0', () => { ... })
```

**Security Characteristics:**
- ✅ Binds to all interfaces (`0.0.0.0`) but typically accessed via `localhost`
- ✅ No authentication required (OS-level user security)
- ✅ No encryption needed for localhost traffic
- ⚠️ Accessible to other users on the same machine
- ⚠️ Accessible to other devices if firewall allows

**When secure:**
- Single-user machine (your personal MacBook)
- Trusted network with firewall
- No sensitive credentials in sessions

### Tailscale VPN Mode (Recommended for Peers)

**Configuration:**
- All nodes listen on `0.0.0.0:23000`
- Communication via Tailscale IPs (100.x.x.x)

**Security Characteristics:**
- ✅ Encrypted tunnel (WireGuard protocol)
- ✅ Private IP space (100.x.x.x)
- ✅ NAT traversal (works behind firewalls)
- ✅ Access control via Tailscale ACLs
- ✅ No exposed ports to public internet

**Setup:**
1. Install Tailscale on all machines
2. Note Tailscale IPs (`tailscale ip`)
3. Add peers using Tailscale IPs in Settings

**When to use:**
- Remote machines (cloud servers, home lab)
- Untrusted networks (coffee shop, coworking)
- Team environments (share access securely)

### Local Network Mode

**Configuration:**
- Peers accessible via LAN IP (192.168.x.x)
- Optional: `.local` domain (Bonjour/mDNS)

**Security Characteristics:**
- ⚠️ Unencrypted traffic (unless you add HTTPS)
- ⚠️ Accessible to anyone on network
- ✅ Fast (no VPN overhead)
- ✅ Simple (no VPN setup)

**When to use:**
- Trusted home network
- Isolated development network
- Performance-critical scenarios (large file transfers)

### What AI Maestro Does NOT Protect

AI Maestro assumes OS-level security:
- ❌ No user authentication (anyone with access can control all agents)
- ❌ No agent-level permissions (all agents visible to all users)
- ❌ No credential encryption (don't store API keys in agent notes)
- ❌ No audit logging (no record of who did what)

**Best Practices:**
- Use OS user accounts to isolate users
- Use environment variables for secrets (not hardcoded)
- Use Tailscale ACLs to restrict network access
- Use tmux access controls if needed

---

## Key Takeaways

1. **Localhost** = this machine, **Remote Host** = other machines in the mesh
2. **Peer mesh** = all nodes are equal, no central server required
3. **Add once** = bidirectional discovery syncs peers automatically
4. **Agents** are automatically organized by naming convention (tmux sessions are the underlying tool)
5. **Agents own their work** — each agent clones what it owns rather than sharing a checkout, because a fleet spread across machines cannot share a filesystem
6. Security relies on OS users + network isolation (Tailscale recommended)
7. Access the dashboard from any connected node - they all show the same agents

**Next Steps:**
- [Use Cases](./USE-CASES.md) - See real-world scenarios
- [Setup Tutorial](./SETUP-TUTORIAL.md) - Connect your first peer
- [Network Access Guide](./NETWORK-ACCESS.md) - Detailed networking setup
