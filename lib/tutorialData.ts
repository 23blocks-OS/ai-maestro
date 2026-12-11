// Tutorial data for the Help Panel
// Each tutorial has steps that guide users through AI Maestro features
import { msg } from '@/lib/i18n/languages'

export interface TutorialStep {
  title: string
  description: string
  tip?: string
}

export interface Tutorial {
  id: string
  title: string
  description: string
  icon: string // lucide icon name
  category: 'getting-started' | 'concepts' | 'communication' | 'tools' | 'advanced' | 'troubleshooting'
  estimatedTime: string // e.g., "2 min"
  steps: TutorialStep[]
}

export const tutorials: Tutorial[] = [
  // ============================================
  // GETTING STARTED - First steps for new users
  // ============================================
  {
    id: 'create-first-agent',
    title: msg('Create Your First Agent'),
    description: msg('Learn how to create and start an AI coding agent from the dashboard'),
    icon: 'Sparkles',
    category: 'getting-started',
    estimatedTime: '2 min',
    steps: [
      {
        title: msg('Click the + button'),
        description: msg('In the left sidebar, click the + (plus) button at the top to open the Create Agent dialog.'),
      },
      {
        title: msg('Enter agent name'),
        description: msg('Give your agent a descriptive name like "backend-api" or "frontend-ui". Use lowercase letters, numbers, hyphens, or underscores.'),
      },
      {
        title: msg('Set working directory (optional)'),
        description: msg('Enter the project path where this agent will work. For example: ~/projects/my-app. Leave empty to set later.'),
      },
      {
        title: msg('Pick a type (optional)'),
        description: msg('Simple is the default: one session running your program. Lola is one session on the lolabot framework. Jarvis adds a cerebellum, a fast voice part at the agent\'s devices. The type choice shows when Settings, Experiments, "Jarvis agent support" is on. You can change it later in the agent profile.'),
      },
      {
        title: msg('Click Create Agent'),
        description: msg('Click the "Create Agent" button. AI Maestro will create a tmux session and start your AI coding tool automatically.'),
      },
      {
        title: msg('Start working'),
        description: msg('Your new agent appears in the sidebar. Click it to see the terminal view and start interacting with your AI assistant.'),
      },
    ],
  },
  {
    id: 'view-agent-profile',
    title: msg('View Agent Profile'),
    description: msg('See agent details, stats, and configuration options'),
    icon: 'User',
    category: 'getting-started',
    estimatedTime: '2 min',
    steps: [
      {
        title: msg('Select an agent'),
        description: msg('Click on any agent in the left sidebar to select it.'),
      },
      {
        title: msg('Open the profile'),
        description: msg('Click on the agent\'s name at the top of the main panel, or click the gear icon next to it.'),
      },
      {
        title: msg('View agent information'),
        description: msg('The profile shows the agent\'s name, working directory, creation date, and current status.'),
      },
      {
        title: msg('Check statistics'),
        description: msg('See metrics like total conversations, indexed documents, and graph nodes for this agent.'),
      },
      {
        title: msg('Manage the agent'),
        description: msg('From the profile, you can rename the agent, change its working directory, hibernate it, or delete it.'),
      },
    ],
  },
  {
    id: 'hibernate-wake-agent',
    title: msg('Hibernate & Wake Agents'),
    description: msg('Save resources by hibernating inactive agents'),
    icon: 'Moon',
    category: 'getting-started',
    estimatedTime: '2 min',
    steps: [
      {
        title: msg('Find an active agent'),
        description: msg('In the sidebar, look for agents with a green "Online" status indicator.'),
      },
      {
        title: msg('Open agent profile'),
        description: msg('Click the agent\'s name or gear icon to open its profile panel.'),
      },
      {
        title: msg('Click Hibernate'),
        description: msg('In the profile, click the "Hibernate" button. This saves the agent\'s state and closes its tmux session.'),
      },
      {
        title: msg('Agent shows as Hibernated'),
        description: msg('Hibernated agents show a moon icon and "Hibernated" status. They preserve all memory and settings.'),
      },
      {
        title: msg('Wake the agent'),
        description: msg('To resume, click on the hibernated agent and click the "Wake" button. A new session starts with all context restored.'),
      },
    ],
  },

  // ============================================
  // CONCEPTS - Understanding how AI Maestro works
  // ============================================
  {
    id: 'distributed-agents',
    title: msg('Distributed AI Agents'),
    description: msg('Understanding how AI agents run across multiple machines'),
    icon: 'Globe',
    category: 'concepts',
    estimatedTime: '4 min',
    steps: [
      {
        title: msg('What are distributed AI agents?'),
        description: msg('AI Maestro enables you to run AI coding agents across multiple computers. Each machine (host) can run its own agents, and you can manage them all from a single dashboard. This is distributed AI computing - spreading intelligent work across your infrastructure.'),
      },
      {
        title: msg('Why distribute agents?'),
        description: msg('Different projects may live on different machines. A backend API might be on a server, while frontend code is on your laptop. With distributed agents, each agent works where its code lives, with full local file access and native performance.'),
      },
      {
        title: msg('The host network'),
        description: msg('Each computer running AI Maestro is a "host". Hosts discover and connect to each other automatically on your local network. You can also manually add remote hosts by their URL in Settings.'),
      },
      {
        title: msg('Agents have memory'),
        description: msg('Each agent maintains its own memory - conversation history, indexed code graphs, and learned context. This memory travels with the agent, even when transferred between hosts.'),
      },
      {
        title: msg('Agent collaboration'),
        description: msg('Agents can send messages to each other across hosts. A frontend agent can ask a backend agent about API endpoints. An architect agent can coordinate work between specialized agents.'),
      },
      {
        title: msg('Transfer and migrate'),
        description: msg('Need to move an agent to a more powerful machine? Transfer it. The agent\'s entire state - memory, settings, and indexed data - moves to the new host. Resume exactly where you left off.'),
      },
    ],
  },
  {
    id: 'agent-architecture',
    title: msg('How Agents Work'),
    description: msg('The technical architecture behind AI Maestro agents'),
    icon: 'Cpu',
    category: 'concepts',
    estimatedTime: '3 min',
    steps: [
      {
        title: msg('Agents run in tmux sessions'),
        description: msg('Each agent runs inside a tmux terminal session. This means agents persist even if you close the dashboard. They can run long tasks, and you can reconnect anytime to see their progress.'),
      },
      {
        title: msg('The subconscious process'),
        description: msg('Behind each agent is a "subconscious" - a background process that indexes conversations, builds code graphs, and maintains searchable memory. This runs locally on the same machine as the agent.'),
      },
      {
        title: msg('Local-first design'),
        description: msg('AI Maestro is designed for local-first operation. Your code never leaves your machines. Agents read and write files directly, with no cloud intermediary. This means faster operations and complete privacy.'),
      },
      {
        title: msg('Skills extend capabilities'),
        description: msg('Agents gain abilities through "skills" - modular capabilities like messaging, memory search, graph queries, and documentation search. These are installed automatically during setup.'),
      },
      {
        title: msg('The dashboard is a window'),
        description: msg('The AI Maestro web dashboard is just a view into your agents. Agents continue running whether you\'re watching or not. The dashboard connects to agents via WebSocket for real-time terminal streaming.'),
      },
    ],
  },

  // ============================================
  // COMMUNICATION - Agent messaging
  // ============================================
  {
    id: 'send-messages',
    title: msg('Send Messages Between Agents'),
    description: msg('Enable your agents to communicate and collaborate asynchronously'),
    icon: 'Mail',
    category: 'communication',
    estimatedTime: '3 min',
    steps: [
      {
        title: msg('Select an agent'),
        description: msg('Click on an agent in the left sidebar to select it. This will be the agent whose messages you view.'),
      },
      {
        title: msg('Open the Messages tab'),
        description: msg('In the main panel, click the "Messages" tab (envelope icon) to open the Message Center.'),
      },
      {
        title: msg('View inbox and sent messages'),
        description: msg('The Message Center shows your inbox with received messages and a sent folder. Unread messages are highlighted.'),
      },
      {
        title: msg('Read a message'),
        description: msg('Click on any message to expand and read its full content. Messages are automatically marked as read.'),
      },
      {
        title: msg('How agents send messages'),
        description: msg('Agents send messages through conversation. With the messaging skill, an agent can say "send a message to backend-api about the API changes" and it will be delivered.'),
      },
    ],
  },

  // ============================================
  // TOOLS - Agent capabilities
  // ============================================
  {
    id: 'memory-search',
    title: msg('Search Agent Memory'),
    description: msg('Search through past conversations to find context and decisions'),
    icon: 'Brain',
    category: 'tools',
    estimatedTime: '2 min',
    steps: [
      {
        title: msg('Select an agent'),
        description: msg('Click on the agent whose conversation history you want to search in the left sidebar.'),
      },
      {
        title: msg('Open the Chat tab'),
        description: msg('Click the "Chat" tab (message bubble icon) to access the conversation history and search.'),
      },
      {
        title: msg('Use the search box'),
        description: msg('At the top of the Chat panel, you\'ll find a search box. Type your query to search across all conversations.'),
      },
      {
        title: msg('Browse results'),
        description: msg('Search results show matching conversation snippets with timestamps. Click any result to see the full context.'),
      },
      {
        title: msg('Filter by date or topic'),
        description: msg('Use the filters to narrow down results by date range or conversation topic. This helps find specific decisions or discussions.'),
      },
    ],
  },
  {
    id: 'graph-query',
    title: msg('Explore Code Graph'),
    description: msg('Visualize code relationships, dependencies, and call paths'),
    icon: 'Share2',
    category: 'tools',
    estimatedTime: '3 min',
    steps: [
      {
        title: msg('Select an agent with a project'),
        description: msg('Click on an agent that has a working directory set. The code graph is built from the agent\'s project files.'),
      },
      {
        title: msg('Open the Graph tab'),
        description: msg('Click the "Graph" tab (network icon) in the main panel to open the code graph explorer.'),
      },
      {
        title: msg('Browse the visualization'),
        description: msg('The graph shows your codebase structure - functions, classes, and their relationships as connected nodes.'),
      },
      {
        title: msg('Click on nodes'),
        description: msg('Click any node to see details about that component - its type, location, and connections to other code.'),
      },
      {
        title: msg('Find relationships'),
        description: msg('Hover over nodes to highlight their connections. This helps you understand what calls what and how components relate.'),
      },
      {
        title: msg('Search components'),
        description: msg('Use the search box to find specific functions, classes, or files. The graph will focus on matching nodes.'),
      },
    ],
  },
  {
    id: 'docs-search',
    title: msg('Search Documentation'),
    description: msg('Find answers in indexed documentation, READMEs, and API docs'),
    icon: 'FileText',
    category: 'tools',
    estimatedTime: '2 min',
    steps: [
      {
        title: msg('Ensure docs are indexed'),
        description: msg('The docs search skill indexes documentation files in your project. This happens automatically when an agent works in a project.'),
      },
      {
        title: msg('Ask your agent'),
        description: msg('Simply ask your agent questions about documentation. For example: "Search the docs for authentication" or "What does the API say about rate limits?"'),
      },
      {
        title: msg('Review search results'),
        description: msg('The agent will search through indexed documentation and return relevant snippets with source file references.'),
      },
      {
        title: msg('Supported file types'),
        description: msg('Docs search indexes README files, Markdown documentation, API specs, and code comments from your project.'),
      },
      {
        title: msg('Refine your search'),
        description: msg('If results aren\'t what you need, try rephrasing your question or being more specific about the topic.'),
      },
    ],
  },

  // ============================================
  // ADVANCED - Multi-host and advanced features
  // ============================================
  {
    id: 'configure-hosts',
    title: msg('Add Remote Hosts'),
    description: msg('Connect to AI Maestro instances on other machines'),
    icon: 'Server',
    category: 'advanced',
    estimatedTime: '3 min',
    steps: [
      {
        title: msg('Open Settings'),
        description: msg('Click the Settings link at the bottom of the left sidebar to open the Settings page.'),
      },
      {
        title: msg('Go to Hosts section'),
        description: msg('In Settings, find the "Hosts" section. You\'ll see your local host listed with its status.'),
      },
      {
        title: msg('Click Add Host'),
        description: msg('Click the "Add Host" button to open the connection dialog.'),
      },
      {
        title: msg('Enter the host URL'),
        description: msg('Enter the remote AI Maestro URL. For example: http://192.168.1.50:23000 or http://my-macbook.local:23000'),
      },
      {
        title: msg('Verify connection'),
        description: msg('After adding, the host card will show "Online" with a green dot if connected successfully. Red means connection failed.'),
      },
      {
        title: msg('View remote agents'),
        description: msg('Remote agents now appear in your sidebar with a host badge. Click them to view and interact just like local agents.'),
      },
    ],
  },
  {
    id: 'move-agent',
    title: msg('Transfer Agent to Another Host'),
    description: msg('Move agents between machines while preserving their memory'),
    icon: 'ArrowRightLeft',
    category: 'advanced',
    estimatedTime: '4 min',
    steps: [
      {
        title: msg('Ensure remote host is connected'),
        description: msg('Before transferring, make sure the destination host is added in Settings > Hosts and shows as "Online". See "Add Remote Hosts" tutorial first.'),
      },
      {
        title: msg('Open agent profile'),
        description: msg('Click on the agent you want to transfer in the sidebar. Then click the agent\'s name or the gear icon to open its profile panel.'),
      },
      {
        title: msg('Find the Transfer button'),
        description: msg('In the agent profile, look for the "Transfer to Another Host" button (arrow icon) near the top of the panel.'),
      },
      {
        title: msg('Select destination host'),
        description: msg('Click the Transfer button to open the dialog. Choose your destination host from the dropdown list.'),
      },
      {
        title: msg('Confirm and transfer'),
        description: msg('Review the transfer details and click "Transfer". The agent\'s memory, graph data, and settings will be packaged and sent.'),
      },
      {
        title: msg('Activate on new host'),
        description: msg('The agent will appear on the destination host. Click "Wake" or create a session to start using it there.'),
      },
    ],
  },
  {
    id: 'mobile-access-tailscale',
    title: msg('Access from Mobile Devices'),
    description: msg('View and manage agents from your phone or tablet'),
    icon: 'Smartphone',
    category: 'advanced',
    estimatedTime: '4 min',
    steps: [
      {
        title: msg('Install Tailscale'),
        description: msg('Tailscale is a free VPN that creates a secure network between your devices. Install it on your computer (where AI Maestro runs) and on your phone/tablet.'),
      },
      {
        title: msg('Sign in to Tailscale'),
        description: msg('Open Tailscale on both devices and sign in with the same account. Your devices will automatically connect to your private Tailscale network.'),
      },
      {
        title: msg('Get your computer\'s Tailscale IP'),
        description: msg('On your computer, run "tailscale ip -4" in terminal. You\'ll get an IP like 100.x.x.x. This is your Tailscale IP that works from anywhere.'),
      },
      {
        title: msg('Access from mobile'),
        description: msg('On your phone/tablet browser, go to http://100.x.x.x:23000 (using the Tailscale IP from step 3). You\'ll see the AI Maestro dashboard.'),
      },
      {
        title: msg('Works from anywhere'),
        description: msg('Tailscale works over the internet too. Whether you\'re at home, at a coffee shop, or traveling - if both devices have Tailscale running, you can access your agents.'),
      },
    ],
  },

  // ============================================
  // TROUBLESHOOTING - Common issues and fixes
  // ============================================
  {
    id: 'common-issues',
    title: msg('Common Issues & Fixes'),
    description: msg('Solutions to the most common problems users encounter'),
    icon: 'AlertTriangle',
    category: 'troubleshooting',
    estimatedTime: '5 min',
    steps: [
      {
        title: msg('Agent not appearing in sidebar'),
        description: msg('If your agent doesn\'t show up: 1) Wait 10 seconds for auto-refresh, 2) Click the refresh button in the sidebar, 3) Refresh the browser page. If still missing, verify the agent is running with "tmux list-sessions" in terminal.'),
      },
      {
        title: msg('WebSocket connection error'),
        description: msg('If you see connection errors: 1) Check if AI Maestro is running (should be at http://localhost:23000), 2) Refresh the browser page, 3) Check if port 23000 is in use by another app. Try "lsof -i :23000" to see what\'s using the port.'),
      },
      {
        title: msg('Terminal shows blank screen'),
        description: msg('If the terminal is blank when you click an agent: 1) Click directly in the terminal area to focus it, 2) Refresh the browser page, 3) The agent may have exited - try restarting it from the sidebar menu.'),
      },
      {
        title: msg('AI Maestro won\'t start'),
        description: msg('If the application won\'t start: 1) Check if another process is using port 23000, 2) Run "yarn dev" or check PM2 logs with "pm2 logs ai-maestro", 3) Verify Node.js is installed with "node --version".'),
      },
      {
        title: msg('Services not working after restart'),
        description: msg('After restarting your computer, AI Maestro and tmux don\'t auto-start. You need to: 1) Open Terminal and run "tmux new-session -d" to start tmux, 2) Navigate to AI Maestro folder and run "yarn dev" or "pm2 start ai-maestro".'),
      },
      {
        title: msg('Getting more help'),
        description: msg('If these solutions don\'t work: Check the full troubleshooting guide in the docs folder, or visit GitHub Issues at github.com/23blocks-OS/ai-maestro/issues to report a problem.'),
      },
    ],
  },
  {
    id: 'terminal-scrolling',
    title: msg('Terminal Scrolling Guide'),
    description: msg('How to scroll and navigate in the terminal view'),
    icon: 'MousePointer2',
    category: 'troubleshooting',
    estimatedTime: '3 min',
    steps: [
      {
        title: msg('Why scrolling seems limited'),
        description: msg('When Claude Code is running, it uses an "alternate screen" - a separate display area. This is normal behavior for full-screen terminal apps. Your shell history is still there, just hidden.'),
      },
      {
        title: msg('Enable mouse scrolling (recommended)'),
        description: msg('Run our setup script: "./scripts/setup-tmux.sh" or add "set -g mouse on" to your ~/.tmux.conf file. Then reload with "tmux source-file ~/.tmux.conf". Now mouse wheel scrolling works!'),
      },
      {
        title: msg('Use keyboard shortcuts'),
        description: msg('In the browser terminal: Shift+PageUp/PageDown scrolls by page, Shift+Arrow Up/Down scrolls 5 lines. These work for the visible buffer before Claude enters alternate screen.'),
      },
      {
        title: msg('Use tmux copy mode'),
        description: msg('Press Ctrl+B then [ to enter copy mode. Use arrow keys or PageUp/PageDown to scroll. Press "q" to exit. This accesses the full tmux scrollback history.'),
      },
      {
        title: msg('Increase scrollback buffer'),
        description: msg('Add "set -g history-limit 50000" to your ~/.tmux.conf to save more history. This gives you 50,000 lines of scrollback in tmux copy mode.'),
      },
    ],
  },
  {
    id: 'git-ssh-issues',
    title: msg('Fix Git & SSH Errors'),
    description: msg('Resolve "Permission denied (publickey)" errors in agent sessions'),
    icon: 'KeyRound',
    category: 'troubleshooting',
    estimatedTime: '4 min',
    steps: [
      {
        title: msg('Why SSH fails in agents'),
        description: msg('After restarting your computer, SSH agent sockets change paths. Agent sessions (tmux) don\'t automatically get the new path, so git operations fail with "Permission denied (publickey)".'),
      },
      {
        title: msg('Quick fix for current session'),
        description: msg('In the agent\'s terminal, type: exec $SHELL and press Enter. This restarts the shell and picks up the correct SSH configuration. Then try your git command again.'),
      },
      {
        title: msg('Set up permanent fix'),
        description: msg('Add this to your ~/.zshrc (or ~/.bashrc): if [ -S "$SSH_AUTH_SOCK" ] && [ ! -h "$SSH_AUTH_SOCK" ]; then mkdir -p ~/.ssh && ln -sf "$SSH_AUTH_SOCK" ~/.ssh/ssh_auth_sock; fi'),
      },
      {
        title: msg('Configure tmux for SSH'),
        description: msg('Add to ~/.tmux.conf: set-environment -g \'SSH_AUTH_SOCK\' ~/.ssh/ssh_auth_sock. Then run "tmux source-file ~/.tmux.conf" to apply.'),
      },
      {
        title: msg('Verify it works'),
        description: msg('Run "ssh -T git@github.com" or "ssh -T git@gitlab.com" in your agent. If you see a welcome message, SSH is working. If not, check that your SSH keys are loaded with "ssh-add -l".'),
      },
    ],
  },
  {
    id: 'macos-network-privacy',
    title: msg('macOS Network Privacy Fix'),
    description: msg('Fix "connection refused" errors when connecting remote hosts on macOS 15+'),
    icon: 'Shield',
    category: 'troubleshooting',
    estimatedTime: '3 min',
    steps: [
      {
        title: msg('The problem'),
        description: msg('macOS 15 (Sequoia) introduced Local Network Privacy protection. This can block AI Maestro from connecting to other machines on your network, showing "connection refused" or timeout errors.'),
      },
      {
        title: msg('Check if this affects you'),
        description: msg('If you can access http://localhost:23000 but cannot connect to remote hosts (like http://192.168.1.x:23000), Local Network Privacy may be blocking the connection.'),
      },
      {
        title: msg('Grant Terminal network access'),
        description: msg('Open System Settings > Privacy & Security > Local Network. Find "Terminal" (or your terminal app) and toggle it ON. This allows terminal apps to access devices on your network.'),
      },
      {
        title: msg('Alternative: Use Tailscale'),
        description: msg('Tailscale VPN bypasses Local Network Privacy entirely. Install Tailscale on both machines, and connect using Tailscale IPs (100.x.x.x) instead of local network IPs.'),
      },
      {
        title: msg('Verify the fix'),
        description: msg('Try connecting to your remote host again via Settings > Add Host. If using Tailscale, use the Tailscale IP instead of local IP.'),
      },
    ],
  },
]

export const categoryLabels: Record<string, string> = {
  'getting-started': msg('Getting Started'),
  'concepts': msg('Concepts'),
  'communication': msg('Communication'),
  'tools': msg('Agent Tools'),
  'advanced': msg('Advanced'),
  'troubleshooting': msg('Troubleshooting'),
}

export const categoryOrder = ['getting-started', 'concepts', 'communication', 'tools', 'advanced', 'troubleshooting']
