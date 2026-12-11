'use client'

import { useEffect, useState } from 'react'
import { languageChoice, LANGUAGES, setLanguageChoice, useT } from '@/lib/i18n'

/** The language of this browser: in Settings, and in the mobile footer (a phone has no Settings page) */
export default function LanguageSelect({ className }: { className?: string }) {
  const t = useT()
  const [choice, setChoice] = useState('auto')
  useEffect(() => { setChoice(languageChoice()) }, [t])
  return (
    <select
      value={choice}
      onChange={e => { setChoice(e.target.value); setLanguageChoice(e.target.value) }}
      aria-label={t('Language')}
      data-testid="language-select"
      className={className}
    >
      <option value="auto">{t('Automatic (browser language)')}</option>
      {/* Each language in its own words, so its readers can find it */}
      <option value="en" lang="en">English</option>
      {Object.entries(LANGUAGES).map(([code, l]) => <option key={code} value={code} lang={code}>{l.name}</option>)}
    </select>
  )
}
