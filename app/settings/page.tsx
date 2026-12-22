'use client'

import { useEffect, useState } from 'react'
import SettingsSidebar from '@/components/SettingsSidebar'
import HostsSection from '@/components/settings/HostsSection'
import AccountsSection from '@/components/settings/AccountsSection'
import DoctorSection from '@/components/settings/DoctorSection'
import ApprovalsSection from '@/components/settings/ApprovalsSection'
import RegistrationsSection from '@/components/settings/RegistrationsSection'
import DeletedAgentsSection from '@/components/settings/DeletedAgentsSection'
import EmailSection from '@/components/settings/EmailSection'
import DomainsSection from '@/components/settings/DomainsSection'
import WebhooksSection from '@/components/settings/WebhooksSection'
import HelpSection from '@/components/settings/HelpSection'
import AboutSection from '@/components/settings/AboutSection'
import OnboardingSection from '@/components/settings/OnboardingSection'
import ExperimentsSection from '@/components/settings/ExperimentsSection'
import MarketplaceSection from '@/components/settings/MarketplaceSection'
import AgentTypesSection from '@/components/settings/AgentTypesSection'
import ModulesSection from '@/components/settings/ModulesSection'
import MemorySection from '@/components/settings/MemorySection'
import TerminalSection from '@/components/settings/TerminalSection'
import DesktopSection from '@/components/settings/DesktopSection'
import LanguageSection from '@/components/settings/LanguageSection'
import VoiceSection from '@/components/settings/VoiceSection'
import { VersionChecker } from '@/components/VersionChecker'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { useT, rich } from '@/lib/i18n'

const SECTIONS = ['hosts', 'accounts', 'doctor', 'approvals', 'registrations', 'deleted-agents', 'email', 'domains', 'webhooks', 'memory', 'terminal', 'desktop', 'language', 'voice', 'help', 'about', 'onboarding', 'experiments', 'marketplace', 'agent-types', 'modules'] as const
type Section = typeof SECTIONS[number]

export default function SettingsPage() {
  const t = useT()
  const [activeSection, setActiveSection] = useState<Section>('hosts')

  // ?section=doctor opens a section directly (read once on mount; no Suspense needed)
  useEffect(() => {
    const s = new URLSearchParams(window.location.search).get('section')
    if ((SECTIONS as readonly string[]).includes(s || '')) setActiveSection(s as Section)
  }, [])

  return (
    <div className="flex flex-col h-screen bg-gray-950 text-white">
      {/* Header Navigation */}
      <div className="border-b border-gray-800 bg-gray-900/50 backdrop-blur flex-shrink-0">
        <div className="px-6 py-4">
          <Link
            href="/"
            className="inline-flex items-center gap-2 text-gray-400 hover:text-white transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            {t('Back to Dashboard')}
          </Link>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar */}
        <SettingsSidebar activeSection={activeSection} onSectionChange={setActiveSection} />

        {/* Content Area */}
        {/* relative: hidden screen-reader labels (sr-only, absolute) stay inside the scroll box instead of stretching the page */}
        <div className="relative flex-1 min-w-0 overflow-y-auto">
          {activeSection === 'hosts' && <HostsSection />}
          {activeSection === 'accounts' && <AccountsSection />}
          {activeSection === 'doctor' && <DoctorSection />}
          {activeSection === 'approvals' && <ApprovalsSection />}
          {activeSection === 'registrations' && <RegistrationsSection />}
          {activeSection === 'deleted-agents' && <DeletedAgentsSection />}
          {activeSection === 'email' && <EmailSection />}
          {activeSection === 'domains' && <DomainsSection />}
          {activeSection === 'webhooks' && <WebhooksSection />}
          {activeSection === 'memory' && <MemorySection />}
          {activeSection === 'terminal' && <TerminalSection />}
          {activeSection === 'desktop' && <DesktopSection />}
          {activeSection === 'language' && <LanguageSection />}
          {activeSection === 'voice' && <VoiceSection />}
          {activeSection === 'agent-types' && <AgentTypesSection />}
          {activeSection === 'modules' && <ModulesSection />}
          {activeSection === 'marketplace' && <MarketplaceSection />}
          {activeSection === 'experiments' && <ExperimentsSection />}
          {activeSection === 'onboarding' && <OnboardingSection />}
          {activeSection === 'help' && <HelpSection />}
          {activeSection === 'about' && <AboutSection />}
        </div>
      </div>

      {/* Footer */}
      <footer className="border-t border-gray-800 bg-gray-950 px-4 py-2 flex-shrink-0">
        <div className="flex flex-col md:flex-row justify-between items-center gap-1 md:gap-0 md:h-5">
          <p className="text-xs md:text-sm text-white leading-none">
            <VersionChecker />{' '}{rich(t('• Made with {span} in Boulder Colorado'), { span: <span className="text-red-500 text-lg inline-block scale-x-125">♥</span> })}
          </p>
          <p className="text-xs md:text-sm text-white leading-none">
            {rich(t('Concept by {a} @ {a2}. Coded by Claude'), { a: <a
              href="https://x.com/jkpelaez"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-gray-300 transition-colors"
            >
              Juan Peláez
            </a>, a2: <a
              href="https://23blocks.com"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-red-500 hover:text-red-400 transition-colors"
            >
              23blocks
            </a> })}
          </p>
        </div>
      </footer>
    </div>
  )
}
