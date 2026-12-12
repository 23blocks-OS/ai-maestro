'use client'

/**
 * The QR code a phone scans to find a host (#798). v 1 holds addresses only, and the app asks before connecting. v 2, on a
 * host with an access token (F058), also holds a one-time pairing code that signs the phone in.
 */
import { useEffect, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { QrCode } from 'lucide-react'
import type { ConnectInfo } from '@/lib/connect-info'
import { getT, rich, useT } from '@/lib/i18n'
import { serverText } from '@/lib/server-text'

export default function ConnectPhoneDialog({ baseUrl = '', onClose }: { baseUrl?: string; onClose: () => void }) {
  const t = useT()
  const [info, setInfo] = useState<ConnectInfo | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    fetch(`${baseUrl}/api/hosts/connect-info`, { signal: AbortSignal.timeout(10000) })
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 404 ? getT()('This host needs a newer AI Maestro') : res.status === 401 ? getT()('That host asks for its access token: open its own dashboard to show its code') : getT()('HTTP {status}', { status: res.status }))
        return res.json()
      })
      .then((data) => { if (live) setInfo(data) })
      .catch((err) => { if (live) setError(err.message) })
    return () => { live = false }
  }, [baseUrl])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t('Connect your phone')} data-testid="connect-phone" className="bg-gray-800 rounded-xl p-6 w-full max-w-sm shadow-2xl border border-gray-700" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-semibold text-white">{info ? t('Connect your phone to {name}', { name: info.name }) : t('Connect your phone')}</h3>
        {error && <p role="alert" className="mt-3 text-sm text-red-300 break-words">{serverText(error)}</p>}
        {!info && !error && <p className="mt-3 text-sm text-gray-400">{t('Loading…')}</p>}
        {info && info.urls.length === 0 && (info.insecureUrls?.length
          ? <p role="alert" className="mt-3 text-sm text-amber-300">{t('This computer has an access token, and a phone could reach it only over plain HTTP on the local network, where the token would travel in the clear. Connect it to Tailscale, or put HTTPS in front (docs/ACCESS-MODES.md).')}</p>
          : <p role="alert" className="mt-3 text-sm text-amber-300">{t('This computer has no address a phone can reach. Connect it to Tailscale or a local network, then try again.')}</p>)}
        {info && info.urls.length > 0 && (
          <>
            <div className="mt-4 flex justify-center">
              <div className="bg-white p-3 rounded-lg">
                <QRCodeSVG value={info.link} size={224} level="M" title={t('Connection code for the AI Maestro app')} />
              </div>
            </div>
            {info.v === 2 ? (
              <p className="mt-4 text-sm text-gray-300">{rich(t('Scan this code with the AI Maestro app. It also signs the phone in, so it works {strong}. Close and open this window for a new one.'), { strong: <strong>{t('once, for 10 minutes')}</strong> })}</p>
            ) : (
              <p className="mt-4 text-sm text-gray-300">{t("Install AI Maestro on your phone, open Tailscale on the phone with the same account, then scan this code with the app or the phone's camera.")}</p>
            )}
            <p className="mt-3 text-xs text-gray-500">{info.v === 2 ? t("Or type one of these, best first, and the host's access token:") : t('Or type one of these, best first:')}</p>
            <ul className="mt-1 space-y-1">
              {info.urls.map((url) => <li key={url} className="text-xs font-mono text-gray-300 break-all select-all">{url}</li>)}
            </ul>
            {!!info.insecureUrls?.length && (
              <p className="mt-3 text-xs text-gray-500">{t('Not listed, because the token would travel in the clear (plain HTTP on the local network):')}{' '}<span className="font-mono">{info.insecureUrls.join(', ')}</span></p>
            )}
          </>
        )}
        <div className="mt-5 flex justify-end">
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded bg-gray-700 hover:bg-gray-600 text-sm text-white">{t('Close')}</button>
        </div>
      </div>
    </div>
  )
}

/** A small QR icon that opens the dialog: the shortcut the sidebar and footer use. baseUrl '' is this host. */
export function ConnectPhoneButton({ baseUrl = '', className = '' }: { baseUrl?: string; className?: string }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title={t('Connect the phone app')} aria-label={t('Connect the phone app')} className={`p-0.5 rounded hover:bg-gray-700 hover:text-gray-200 ${className}`}>
        <QrCode className="w-3.5 h-3.5" />
      </button>
      {open && <ConnectPhoneDialog baseUrl={baseUrl} onClose={() => setOpen(false)} />}
    </>
  )
}
