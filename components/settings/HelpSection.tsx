'use client'

import { Book, ExternalLink, Terminal, Server, MessageSquare, FileText, GitBranch, Search } from 'lucide-react'
import { useT, rich } from '@/lib/i18n'

export default function HelpSection() {
  const t = useT()
  const guides = [
    {
      icon: Terminal,
      title: t('Getting Started'),
      description: t('Learn how to create and manage AI agents with tmux sessions'),
      topics: [
        t('Creating your first agent'),
        t('Navigating the dashboard'),
        t('Understanding agent hierarchy'),
        t('Working with terminal sessions'),
      ],
    },
    {
      icon: Server,
      title: t('Remote Hosts (Peer Mesh)'),
      description: t('Configure AI Maestro to manage sessions across multiple machines'),
      topics: [
        t('What is the peer mesh network?'),
        t('Adding a remote host'),
        t('Testing host connectivity'),
        t('Creating sessions on remote hosts'),
        t('Network requirements (Tailscale, local network)'),
      ],
    },
    {
      icon: MessageSquare,
      title: t('Inter-Agent Messaging'),
      description: t('Enable agents to communicate asynchronously'),
      topics: [
        t('Sending messages between agents'),
        t('Reading and replying to messages'),
        t('Message priorities and status'),
        t('Using the messaging CLI scripts'),
      ],
    },
    {
      icon: GitBranch,
      title: t('Code Graph Query'),
      description: t('Query code relationships and understand your codebase structure'),
      topics: [
        t('Understanding code dependencies'),
        t('Finding function callers and callees'),
        t('Exploring module relationships'),
        t('Querying the code graph database'),
      ],
    },
    {
      icon: Search,
      title: t('Documents Search'),
      description: t('Search and retrieve information from auto-generated documentation'),
      topics: [
        t('Searching function signatures'),
        t('Finding API documentation'),
        t('Querying class definitions'),
        t('Semantic search across docs'),
      ],
    },
    {
      icon: FileText,
      title: t('Agent Notes & Logging'),
      description: t('Document your work and track agent activity'),
      topics: [
        t('Adding notes to agents'),
        t('Viewing agent logs'),
        t('Exporting terminal history'),
        t('Organizing agent workspaces'),
      ],
    },
  ]

  const links = [
    {
      label: t('GitHub Repository'),
      url: 'https://github.com/23blocks-OS/ai-maestro',
      description: t('View source code and contribute'),
    },
    {
      label: t('Report an Issue'),
      url: 'https://github.com/23blocks-OS/ai-maestro/issues',
      description: t('Found a bug? Let us know'),
    },
    {
      label: t('Documentation'),
      url: 'https://github.com/23blocks-OS/ai-maestro/blob/main/README.md',
      description: t('Full project documentation'),
    },
  ]

  return (
    <div className="max-w-4xl mx-auto p-6 space-y-8">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-semibold text-white mb-2">{t('Help & Documentation')}</h1>
        <p className="text-sm text-gray-400">
          {t('Learn how to use AI Maestro to manage your Claude Code sessions')}
        </p>
      </div>

      {/* Guides */}
      <div className="space-y-4">
        <h2 className="text-lg font-medium text-white flex items-center gap-2">
          <Book className="w-5 h-5 text-blue-400" />
          {t('Guides')}
        </h2>
        <div className="grid gap-4">
          {guides.map((guide) => {
            const Icon = guide.icon
            return (
              <div
                key={guide.title}
                className="p-5 bg-gray-800/30 border border-gray-700 rounded-lg hover:bg-gray-800/50 transition-colors"
              >
                <div className="flex items-start gap-4 mb-3">
                  <div className="p-2 bg-blue-500/10 border border-blue-500/30 rounded-lg">
                    <Icon className="w-5 h-5 text-blue-400" />
                  </div>
                  <div className="flex-1">
                    <h3 className="text-lg font-medium text-white mb-1">{guide.title}</h3>
                    <p className="text-sm text-gray-400">{guide.description}</p>
                  </div>
                </div>
                <ul className="ml-14 space-y-1.5">
                  {guide.topics.map((topic) => (
                    <li key={topic} className="text-sm text-gray-300 flex items-start gap-2">
                      <span className="text-blue-400 mt-1">•</span>
                      <span>{topic}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )
          })}
        </div>
      </div>

      {/* External Links */}
      <div className="space-y-4">
        <h2 className="text-lg font-medium text-white flex items-center gap-2">
          <ExternalLink className="w-5 h-5 text-blue-400" />
          {t('Resources')}
        </h2>
        <div className="grid gap-3">
          {links.map((link) => (
            <a
              key={link.url}
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between p-4 bg-gray-800/30 border border-gray-700 rounded-lg hover:bg-gray-800/50 hover:border-blue-500/50 transition-all group"
            >
              <div>
                <div className="font-medium text-white group-hover:text-blue-400 transition-colors">
                  {link.label}
                </div>
                <div className="text-sm text-gray-400">{link.description}</div>
              </div>
              <ExternalLink className="w-4 h-4 text-gray-400 group-hover:text-blue-400 transition-colors" />
            </a>
          ))}
        </div>
      </div>

      {/* Quick Tips */}
      <div className="p-5 bg-blue-500/5 border border-blue-500/20 rounded-lg">
        <h3 className="text-lg font-medium text-blue-400 mb-3">{t('💡 Quick Tips')}</h3>
        <ul className="space-y-2 text-sm text-gray-300">
          <li className="flex items-start gap-2">
            <span className="text-blue-400 mt-1">•</span>
            <span>
              {rich(t('{strong} Use Shift+PageUp/Down to scroll in the terminal'), { strong: <strong>{t('Keyboard shortcuts:')}</strong> })}
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="text-blue-400 mt-1">•</span>
            <span>
              {rich(t('{strong} Use format level1-level2-name (e.g., apps-notify-batman) for automatic grouping'), { strong: <strong>{t('Naming convention:')}</strong> })}
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="text-blue-400 mt-1">•</span>
            <span>
              {rich(t('{strong} Click the notes section below the terminal to document your work'), { strong: <strong>{t('Agent notes:')}</strong> })}
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="text-blue-400 mt-1">•</span>
            <span>
              {rich(t('{strong} Use Tailscale for secure remote access to peers across the internet'), { strong: <strong>{t('Remote hosts:')}</strong> })}
            </span>
          </li>
        </ul>
      </div>
    </div>
  )
}
