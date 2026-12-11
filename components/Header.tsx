'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useExperiment } from '@/hooks/useExperiment'
import { MonitorSmartphone, Menu, HelpCircle, Grid3X3, Users, FolderKanban, UserCircle, Puzzle, Tablet, LayoutGrid, FolderGit2, Building2, BellRing, Globe, Contact } from 'lucide-react'
import { useT } from '@/lib/i18n'

interface HeaderProps {
  onToggleSidebar?: () => void
  sidebarCollapsed?: boolean
  activeAgentId?: string | null
  onOpenHelp?: () => void
  onSwitchLayout?: () => void
}

export default function Header({ onToggleSidebar, sidebarCollapsed, activeAgentId, onOpenHelp, onSwitchLayout }: HeaderProps) {
  const t = useT()
  const immersiveUrl = activeAgentId ? `/immersive?agent=${encodeURIComponent(activeAgentId)}` : '/immersive'
  const companionUrl = activeAgentId ? `/companion?agent=${encodeURIComponent(activeAgentId)}` : '/companion'
  const zoomUrl = '/zoom'
  // World view is a beta: its button shows only where Settings → Experiments turned it on
  const { enabled: worldEnabled } = useExperiment('world-view')
  // The page you are on is marked, so the same header serves every page
  const pathname = usePathname()
  const here = (href: string) => (pathname === href || pathname?.startsWith(href + '/') ? ' ring-2 ring-white/70 ring-offset-1 ring-offset-gray-950' : '')

  return (
    <header className="border-b border-gray-800 bg-gray-950 px-4 py-2 flex-shrink-0">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3 flex-shrink-0 mr-3">
          {onToggleSidebar && (
            <button
              onClick={onToggleSidebar}
              className="p-1 rounded-lg hover:bg-gray-800 transition-all duration-200 text-gray-400 hover:text-gray-300"
              aria-label={sidebarCollapsed ? t('Expand sidebar') : t('Collapse sidebar')}
              title={sidebarCollapsed ? t('Expand sidebar') : t('Collapse sidebar')}
            >
              <Menu className="w-4 h-4" />
            </button>
          )}
          <Link href="/" className="text-sm text-white hover:text-gray-200">AI Maestro</Link>
        </div>
        <div className="flex items-center gap-2 min-w-0 overflow-x-auto py-1 [&>*]:flex-shrink-0 [&>*]:whitespace-nowrap">
          {onOpenHelp && (
            <button
              onClick={onOpenHelp}
              className="text-sm px-3 py-1 bg-white hover:bg-gray-100 text-gray-900 rounded transition-colors flex items-center gap-1.5 font-medium"
              title={t('Open Help & Tutorials')}
            >
              <HelpCircle className="w-3.5 h-3.5" />
              {t('Help')}
            </button>
          )}
          <Link
            href="/teams"
            className={`text-sm px-3 py-1 bg-teal-600 hover:bg-teal-700 text-white rounded transition-colors flex items-center gap-1.5${here('/teams')}`}
            title={t('Manage Teams')}
          >
            <FolderKanban className="w-3.5 h-3.5" />
            {t('Teams')}
          </Link>
          <a
            href="/projects"
            className={`text-sm px-3 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded transition-colors flex items-center gap-1.5${here('/projects')}`}
            title={t('Projects: work that crosses agents and teams')}
          >
            <FolderGit2 className="w-3.5 h-3.5" />
            {t('Projects')}
          </a>
          <a
            href="/org"
            className={`text-sm px-3 py-1 bg-sky-600 hover:bg-sky-700 text-white rounded transition-colors flex items-center gap-1.5${here('/org')}`}
            title={t("Organization: a company's agents, work and relations")}
          >
            <Building2 className="w-3.5 h-3.5" />
            {t('Org')}
          </a>
          <a
            href="/agent-homes"
            className={`text-sm px-3 py-1 bg-rose-700 hover:bg-rose-600 text-white rounded transition-colors flex items-center gap-1.5${here('/agent-homes')}`}
            title={t('The real devices your agents own')}
          >
            <MonitorSmartphone className="w-3.5 h-3.5" />
            {t('Devices')}
          </a>
          <a
            href="/people"
            className={`text-sm px-3 py-1 bg-violet-600 hover:bg-violet-700 text-white rounded transition-colors flex items-center gap-1.5${here('/people')}`}
            title={t('People: the humans who work with your agents')}
          >
            <Contact className="w-3.5 h-3.5" />
            {t('People')}
          </a>
          <a
            href="/matrix"
            className={`text-sm px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded transition-colors flex items-center gap-1.5${here('/matrix')}`}
            title={t('Eisenhower matrix of every agent')}
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            {t('Matrix')}
          </a>
          <a
            href="/attention"
            className={`text-sm px-3 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded transition-colors flex items-center gap-1.5${here('/attention')}`}
            title={t('Attention: what needs you, across every agent and host')}
          >
            <BellRing className="w-3.5 h-3.5" />
            {t('Attention')}
          </a>
          <a
            href="/team-meeting"
            className={`text-sm px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded transition-colors flex items-center gap-1.5${here('/team-meeting')}`}
            title={t('Team Meeting')}
          >
            <Users className="w-3.5 h-3.5" />
            {t('Meeting')}
          </a>
          <a
            href="/plugin-builder"
            className={`text-sm px-3 py-1 bg-cyan-600 hover:bg-cyan-700 text-white rounded transition-colors flex items-center gap-1.5${here('/plugin-builder')}`}
            title={t('Plugin Builder')}
          >
            <Puzzle className="w-3.5 h-3.5" />
            {t('Plugins')}
          </a>
          <a
            href={zoomUrl}
            className="text-sm px-3 py-1 bg-violet-600 hover:bg-violet-700 text-white rounded transition-colors flex items-center gap-1.5"
          >
            <Grid3X3 className="w-3.5 h-3.5" />
            {t('Zoom')}
          </a>
          {worldEnabled && (
            <a
              href="/world"
              className={`text-sm px-3 py-1 bg-green-600 hover:bg-green-700 text-white rounded transition-colors flex items-center gap-1.5${here('/world')}`}
              title={t('World (beta): hosts and orgs as islands, agents as figures')}
            >
              <Globe className="w-3.5 h-3.5" />
              {t('World')}
            </a>
          )}
          <a
            href={companionUrl}
            className="text-sm px-3 py-1 bg-pink-600 hover:bg-pink-700 text-white rounded transition-colors flex items-center gap-1.5"
            title={t('Companion Mode')}
          >
            <UserCircle className="w-3.5 h-3.5" />
            {t('Companion')}
          </a>
          <a
            href={immersiveUrl}
            className="text-sm px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
          >
            {t('Immersive Experience')}
          </a>
          {onSwitchLayout && (
            <button
              onClick={onSwitchLayout}
              className="p-1.5 rounded-lg hover:bg-gray-800 transition-colors text-gray-400 hover:text-gray-300"
              aria-label={t('Switch to tablet layout')}
              title={t('Switch to tablet layout')}
            >
              <Tablet className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    </header>
  )
}
