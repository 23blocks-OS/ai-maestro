'use client'

import { Languages } from 'lucide-react'
import LanguageSelect from '@/components/LanguageSelect'
import { useT } from '@/lib/i18n'

export default function LanguageSection() {
  const t = useT()
  return (
    <div className="p-6 max-w-4xl mx-auto">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-white mb-2 flex items-center gap-2">
          <Languages className="w-6 h-6" /> {t('Language')}
        </h1>
        <p className="text-gray-400 text-sm">{t('The language of this dashboard in this browser. Your agents keep speaking the language you use with them.')}</p>
      </div>

      <div className="bg-gray-900/50 border border-gray-800 rounded-lg p-4 flex items-center justify-between gap-4">
        <div>
          <div className="text-sm font-medium text-gray-100">{t('Interface language')}</div>
          <div className="text-xs text-gray-400 mt-0.5">{t('Text that is not translated yet appears in English.')}</div>
        </div>
        <LanguageSelect className="px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-sm text-gray-100 focus:outline-none focus:border-blue-500" />
      </div>
    </div>
  )
}
