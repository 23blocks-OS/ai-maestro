import { rich, useT } from '@/lib/i18n'
import { VersionChecker } from '@/components/VersionChecker'
import { ConnectPhoneButton } from '@/components/ConnectPhoneDialog'

/** The app's footer: the version, and who made it. One copy for every page that shows the app chrome. */
export default function Footer() {
  const t = useT()
  return (
    <footer className="border-t border-gray-800 bg-gray-950 px-4 py-2 flex-shrink-0">
      <div className="flex flex-col md:flex-row justify-between items-center gap-1 md:gap-0 md:h-5">
        <p className="text-xs md:text-sm text-white leading-none">
          <VersionChecker />{' '}{rich(t('• Made with {span} in Boulder Colorado'), { span: <span className="text-red-500 text-lg inline-block scale-x-125">♥</span> })}
        </p>
        <p className="flex items-center gap-2 text-xs text-gray-400 leading-none">
          <span>{t('Get the app')}</span>
          <a href="https://apps.apple.com/us/app/id6823011943" target="_blank" rel="noopener noreferrer" className="text-gray-300 hover:text-white transition-colors">App Store</a>
          <a href="https://play.google.com/store/apps/details?id=com.twentythreeblocks.aimaestro" target="_blank" rel="noopener noreferrer" className="text-gray-300 hover:text-white transition-colors">Google Play</a>
          <ConnectPhoneButton />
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
  )
}
