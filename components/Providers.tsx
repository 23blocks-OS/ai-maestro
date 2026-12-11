'use client'

import { useEffect } from 'react'
import { ToastProvider } from '@/contexts/ToastContext'
import { installHttpsAgentCalls } from '@/lib/https-agent-calls'
import { languageReady } from '@/lib/i18n'
import { installImeGuard } from '@/lib/ime-guard'

// Before any panel fetches: on an HTTPS address, calls to another host's agent go through this host
installHttpsAgentCalls()
installImeGuard()

export default function Providers({ children }: { children: React.ReactNode }) {
  // The page is hidden until its language is in (LANGUAGE_SCRIPT in app/layout.tsx)
  useEffect(() => { void languageReady.then(() => document.documentElement.removeAttribute('data-language-wait')) }, [])
  return <ToastProvider>{children}</ToastProvider>
}
