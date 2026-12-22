'use client'

import { ShieldCheck, Server, KeyRound, Stethoscope, HelpCircle, Info, Compass, FlaskConical, Webhook, Globe, Store, Brain, SquareTerminal, Languages, AudioLines, Shapes, Puzzle, Monitor, UserCheck, RotateCcw, Mail } from 'lucide-react'
import { LANGUAGES, useT } from '@/lib/i18n'

interface SettingsSidebarProps {
  activeSection: 'hosts' | 'accounts' | 'doctor' | 'approvals' | 'registrations' | 'deleted-agents' | 'email' | 'domains' | 'webhooks' | 'memory' | 'terminal' | 'desktop' | 'language' | 'voice' | 'help' | 'about' | 'onboarding' | 'experiments' | 'marketplace' | 'agent-types' | 'modules'
  onSectionChange: (section: 'hosts' | 'accounts' | 'doctor' | 'approvals' | 'registrations' | 'deleted-agents' | 'email' | 'domains' | 'webhooks' | 'memory' | 'terminal' | 'desktop' | 'language' | 'voice' | 'help' | 'about' | 'onboarding' | 'experiments' | 'marketplace' | 'agent-types' | 'modules') => void
}

export default function SettingsSidebar({ activeSection, onSectionChange }: SettingsSidebarProps) {
  const t = useT()
  const sections = [
    {
      id: 'hosts' as const,
      label: t('Hosts'),
      icon: Server,
      description: t('Manage remote workers'),
    },
    {
      id: 'accounts' as const,
      label: t('Accounts'),
      icon: KeyRound,
      description: t('Which account each agent uses'),
    },
    {
      id: 'doctor' as const,
      label: t('Doctor'),
      icon: Stethoscope,
      description: t('Check agents and hosts'),
    },
    {
      id: 'approvals' as const,
      label: t('Approvals'),
      icon: ShieldCheck,
      description: t('Messages and calls waiting'),
    },
    {
      id: 'registrations' as const,
      label: t('Registrations'),
      icon: UserCheck,
      description: t('New agents and gateways waiting'),
    },
    {
      id: 'deleted-agents' as const,
      label: t('Deleted agents'),
      icon: RotateCcw,
      description: t('Restore within 30 days'),
    },
    {
      id: 'email' as const,
      label: t('Email'),
      icon: Mail,
      description: t('Mailboxes for your agents'),
    },
    {
      id: 'domains' as const,
      label: t('Domains'),
      icon: Globe,
      description: t('Email domains'),
    },
    {
      id: 'webhooks' as const,
      label: t('Webhooks'),
      icon: Webhook,
      description: t('Event subscriptions'),
    },
    {
      id: 'memory' as const,
      label: t('Memory'),
      icon: Brain,
      description: t('Memory classifier'),
    },
    {
      id: 'terminal' as const,
      label: t('Terminal'),
      icon: SquareTerminal,
      description: t('Copy on select, scrolling'),
    },
    {
      id: 'desktop' as const,
      label: t('Desktop'),
      icon: Monitor,
      description: t('Sidebar widgets to show'),
    },
    {
      id: 'language' as const,
      label: t('Language'),
      icon: Languages,
      description: ['English', ...Object.values(LANGUAGES).map(l => l.name)].join(', '),
    },
    {
      id: 'voice' as const,
      label: t('Voice'),
      icon: AudioLines,
      description: t('Voiceprint consent text'),
    },
    {
      id: 'agent-types' as const,
      label: t('Agent types'),
      icon: Shapes,
      description: t('Add types from a repo'),
    },
    {
      id: 'modules' as const,
      label: t('Modules'),
      icon: Puzzle,
      description: t('Features that plug in'),
    },
    {
      id: 'marketplace' as const,
      label: t('Marketplace'),
      icon: Store,
      description: t('Browse skills'),
    },
    {
      id: 'experiments' as const,
      label: t('Experiments'),
      icon: FlaskConical,
      description: t('Try new features'),
    },
    {
      id: 'onboarding' as const,
      label: t('Onboarding'),
      icon: Compass,
      description: t('Getting started guide'),
    },
    {
      id: 'help' as const,
      label: t('Help'),
      icon: HelpCircle,
      description: t('Documentation & guides'),
    },
    {
      id: 'about' as const,
      label: t('About'),
      icon: Info,
      description: t('Version & info'),
    },
  ]

  return (
    <div className="relative w-64 flex-shrink-0 min-h-0 overflow-y-auto border-r border-gray-800 bg-gray-900/50 p-4 flex flex-col">
      <h2 className="text-lg font-semibold text-white mb-1 px-2">{t('Settings')}</h2>
      <p className="text-xs text-gray-400 mb-6 px-2">{t('Configure AI Maestro')}</p>

      <nav className="space-y-1">
        {sections.map((section) => {
          const Icon = section.icon
          const isActive = activeSection === section.id

          return (
            <button
              key={section.id}
              onClick={() => onSectionChange(section.id)}
              className={`w-full flex items-start gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 ${
                isActive
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/20'
                  : 'text-gray-300 hover:bg-gray-800/50 hover:text-white'
              }`}
            >
              <Icon className={`w-5 h-5 mt-0.5 flex-shrink-0 ${isActive ? 'text-white' : 'text-gray-400'}`} />
              <div className="flex-1 text-left">
                <div className={`font-medium ${isActive ? 'text-white' : 'text-gray-200'}`}>
                  {section.label}
                </div>
                <div className={`text-xs ${isActive ? 'text-blue-100' : 'text-gray-500'}`}>
                  {section.description}
                </div>
              </div>
            </button>
          )
        })}
      </nav>
    </div>
  )
}
