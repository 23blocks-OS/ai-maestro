import type { Metadata, Viewport } from 'next'
import { Archivo, JetBrains_Mono } from 'next/font/google'
import Providers from '@/components/Providers'
import ClientDiagnostics from '@/components/ClientDiagnostics'
import { LANGUAGE_SCRIPT } from '@/lib/i18n/languages'
import './globals.css'

// Archivo: a signage grotesque with a real width axis, so one family covers UI
// text and condensed labels without loading a second face.
const sans = Archivo({
  subsets: ['latin'],
  axes: ['wdth'],
  variable: '--font-sans',
  display: 'swap',
})

// Mono is for code, terminal output, ids and quantities — not decoration.
const mono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-mono',
  display: 'swap',
})

export const metadata: Metadata = {
  title: 'AI Maestro',
  description: 'Orchestrate multiple AI coding agents from one beautiful dashboard',
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '16x16 32x32 48x48' },
      { url: '/favicon.svg', type: 'image/svg+xml' },
    ],
    apple: '/icons/apple-touch-icon.png',
  },
  appleWebApp: { capable: true, title: 'AI Maestro', statusBarStyle: 'default' },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    // The first script may set another language (F152) before React hydrates
    <html lang="en" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: LANGUAGE_SCRIPT }} /></head>
      <body className={`${sans.variable} ${mono.variable} font-sans`}><ClientDiagnostics /><Providers>{children}</Providers></body>
    </html>
  )
}
