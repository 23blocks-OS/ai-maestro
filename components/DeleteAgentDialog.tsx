'use client'

import { useState } from 'react'
import { useDeviceCount } from '@/hooks/useDeviceCount'
import { motion, AnimatePresence } from 'framer-motion'
import { AlertTriangle, Download, Trash2, X, Zap } from 'lucide-react'
import { useT, rich } from '@/lib/i18n'
import { serverText } from '@/lib/server-text'

interface DeleteAgentDialogProps {
  isOpen: boolean
  onClose: () => void
  onConfirm: () => Promise<void>
  agentId: string
  agentAlias: string
  agentDisplayName?: string
  hostUrl?: string  // Base URL for remote hosts
}

export default function DeleteAgentDialog({
  isOpen,
  onClose,
  onConfirm,
  agentId,
  agentAlias,
  agentDisplayName,
  hostUrl = '',
}: DeleteAgentDialogProps) {
  const t = useT()
  const deviceCount = useDeviceCount(isOpen, hostUrl, agentId)
  const [deleting, setDeleting] = useState(false)
  const [confirmText, setConfirmText] = useState('')
  const [phase, setPhase] = useState<'confirm' | 'deleting' | 'done'>('confirm')
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)

  const displayName = agentDisplayName || agentAlias

  const handleDelete = async () => {
    if (confirmText !== agentAlias) return

    setPhase('deleting')
    setDeleting(true)

    try {
      await onConfirm()
      setPhase('done')
      // Auto-close after showing success
      setTimeout(() => {
        onClose()
        // Reset state
        setPhase('confirm')
        setConfirmText('')
        setDeleting(false)
      }, 1500)
    } catch (error) {
      console.error('Failed to delete agent:', error)
      setDeleting(false)
      setPhase('confirm')
    }
  }

  const handleClose = () => {
    if (deleting) return
    onClose()
    setPhase('confirm')
    setConfirmText('')
    setExportError(null)
  }

  // Download agent data as ZIP via fetch() with proper error handling
  const handleExport = async () => {
    setExporting(true)
    setExportError(null)
    try {
      const res = await fetch(`${hostUrl}/api/agents/${agentId}/export`)
      if (!res.ok) {
        const errBody = await res.text()
        throw new Error(errBody || t('Export failed ({status})', { status: res.status }))
      }
      // Trigger browser download from the response blob
      const blob = await res.blob()
      if (blob.size === 0) {
        setExportError(t('Export returned empty file'))
        return
      }
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      // Derive filename from Content-Disposition header or fall back to agent alias
      const disposition = res.headers.get('Content-Disposition')
      const filenameMatch = disposition?.match(/filename\*=UTF-8''([^;]+)/) || disposition?.match(/filename="?([^"]+)"?/)
      a.download = filenameMatch?.[1] || `${agentAlias}-export.zip`
      document.body.appendChild(a)
      a.click()
      // Cleanup the temporary link and object URL
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } catch (err) {
      console.error('Agent export failed:', err)
      setExportError(err instanceof Error ? err.message : t('Export failed'))
    } finally {
      setExporting(false)
    }
  }

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[70] flex items-center justify-center p-4">
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.95 }}
        className="bg-gray-900 border border-red-500/30 rounded-xl shadow-2xl w-full max-w-md overflow-hidden"
      >
        <AnimatePresence mode="wait">
          {phase === 'confirm' && (
            <motion.div
              key="confirm"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
            >
              {/* Header */}
              <div className="bg-red-500/10 border-b border-red-500/20 px-6 py-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-lg bg-red-500/20 flex items-center justify-center">
                      <AlertTriangle className="w-5 h-5 text-red-400" />
                    </div>
                    <div>
                      <h3 className="text-lg font-semibold text-red-300">{t('Delete Agent')}</h3>
                      <p className="text-sm text-gray-400">{t('This action cannot be undone')}</p>
                    </div>
                  </div>
                  <button
                    onClick={handleClose}
                    className="p-2 rounded-lg hover:bg-gray-800 transition-all text-gray-400 hover:text-gray-200"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {/* Content */}
              <div className="p-6 space-y-4">
                <div className="bg-red-500/5 border border-red-500/20 rounded-lg p-4">
                  <p className="text-sm text-gray-300 mb-3">
                    {t('You are about to delete:')}
                  </p>
                  <div className="flex items-center gap-3 p-3 bg-gray-800/50 rounded-lg">
                    <span className="text-2xl">🤖</span>
                    <div>
                      <div className="font-semibold text-white">{displayName}</div>
                    </div>
                  </div>
                </div>

                <div className="space-y-3">
                  <p className="text-sm text-gray-400">
                    {t('What happens:')}
                  </p>
                  <ul className="space-y-2 text-sm">
                    <li className="flex items-center gap-2 text-gray-300">
                      <span className="w-1.5 h-1.5 rounded-full bg-red-400" />
                      {t('It stops now and receives no more messages')}
                    </li>
                    <li className="flex items-center gap-2 text-gray-300">
                      <span className="w-1.5 h-1.5 rounded-full bg-red-400" />
                      {t('For 30 days you can restore it, with its messages, in Settings > Deleted agents')}
                    </li>
                    <li className="flex items-center gap-2 text-gray-300">
                      <span className="w-1.5 h-1.5 rounded-full bg-red-400" />
                      {t('After that, its messages and its identity are deleted for good')}
                    </li>
                    {deviceCount > 0 && (
                      <li className="flex items-center gap-2 text-gray-300">
                        <span className="w-1.5 h-1.5 rounded-full bg-red-400" />
                        {deviceCount === 1 ? t('Its device stops working') : t('Its {deviceCount} devices stop working', { deviceCount })}
                      </li>
                    )}
                  </ul>
                </div>

                {/* Export prompt -- lets user download agent data before confirming deletion */}
                <div className="bg-blue-500/10 border border-blue-500/30 rounded-lg p-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm text-blue-400 font-medium">{t('Want to keep a backup?')}</p>
                      <p className="text-xs text-zinc-400 mt-1">
                        {t('Export this agent as a ZIP file before deleting.')}
                      </p>
                    </div>
                    <button
                      onClick={handleExport}
                      disabled={exporting || deleting}
                      className="px-3 py-1.5 text-sm bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded transition-colors flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {exporting ? t('Exporting...') : t('Export')}
                    </button>
                  </div>
                  {exportError && (
                    <p className="text-xs text-red-400 mt-2">{t('Export failed: {exportError}', { exportError: serverText(exportError) })}</p>
                  )}
                </div>

                <div className="pt-2">
                  <label className="block text-sm font-medium text-gray-300 mb-2">
                    {rich(t('Type {span} to confirm:'), { span: <span className="font-mono text-red-400">{agentAlias}</span> })}
                  </label>
                  <input
                    type="text"
                    value={confirmText}
                    onChange={(e) => setConfirmText(e.target.value)}
                    placeholder={agentAlias}
                    className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-red-500 transition-colors"
                    autoFocus
                  />
                </div>
              </div>

              {/* Footer */}
              <div className="border-t border-gray-800 px-6 py-4 flex items-center justify-end gap-3">
                <button
                  onClick={handleClose}
                  className="px-4 py-2 text-sm font-medium text-gray-300 hover:text-white transition-colors"
                >
                  {t('Cancel')}
                </button>
                <button
                  onClick={handleDelete}
                  disabled={confirmText !== agentAlias || deleting || exporting}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg transition-colors text-sm font-medium flex items-center gap-2"
                >
                  <Trash2 className="w-4 h-4" />
                  {t('Delete')}
                </button>
              </div>
            </motion.div>
          )}

          {phase === 'deleting' && (
            <motion.div
              key="deleting"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="p-8"
            >
              <DeletingAnimation agentName={displayName} />
            </motion.div>
          )}

          {phase === 'done' && (
            <motion.div
              key="done"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="p-8"
            >
              <DeletedAnimation agentName={displayName} />
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </div>
  )
}

// Deleting Animation
function DeletingAnimation({ agentName }: { agentName: string }) {
  const t = useT()
  return (
    <div className="flex flex-col items-center justify-center py-4">
      {/* Pulsing danger zone */}
      <motion.div
        className="absolute inset-0 bg-red-500/10 blur-3xl"
        animate={{
          opacity: [0.2, 0.4, 0.2],
          scale: [1, 1.1, 1],
        }}
        transition={{
          duration: 1.5,
          repeat: Infinity,
        }}
      />

      {/* Central animation */}
      <div className="relative">
        {/* Spinning ring */}
        <motion.div
          className="absolute inset-0 rounded-full border-2 border-red-500/30"
          style={{ width: 100, height: 100, marginLeft: -10, marginTop: -10 }}
          animate={{
            rotate: 360,
            borderColor: ['rgba(239, 68, 68, 0.3)', 'rgba(239, 68, 68, 0.6)', 'rgba(239, 68, 68, 0.3)'],
          }}
          transition={{
            rotate: { duration: 2, repeat: Infinity, ease: 'linear' },
            borderColor: { duration: 1, repeat: Infinity },
          }}
        />

        {/* Fading agent emoji */}
        <motion.div
          className="text-6xl relative z-10"
          animate={{
            opacity: [1, 0.5, 1],
            scale: [1, 0.9, 1],
          }}
          transition={{
            duration: 1,
            repeat: Infinity,
          }}
        >
          🤖
        </motion.div>

        {/* Lightning bolts */}
        {[...Array(4)].map((_, i) => (
          <motion.div
            key={i}
            className="absolute"
            style={{
              top: '50%',
              left: '50%',
            }}
            initial={{
              x: 0,
              y: 0,
              opacity: 0,
              scale: 0,
            }}
            animate={{
              x: Math.cos((i * Math.PI * 2) / 4) * 50,
              y: Math.sin((i * Math.PI * 2) / 4) * 50,
              opacity: [0, 1, 0],
              scale: [0, 1, 0],
            }}
            transition={{
              duration: 0.8,
              delay: i * 0.2,
              repeat: Infinity,
            }}
          >
            <Zap className="w-5 h-5 text-red-400" fill="currentColor" />
          </motion.div>
        ))}
      </div>

      {/* Status text */}
      <motion.div
        className="mt-8 text-center"
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
      >
        <span className="text-lg font-medium text-red-400">{t('Deleting {agentName}...', { agentName })}</span>
        <p className="text-sm text-gray-500 mt-1">{t('Please wait')}</p>
      </motion.div>
    </div>
  )
}

// Deleted Animation
function DeletedAnimation({ agentName }: { agentName: string }) {
  const t = useT()
  return (
    <div className="flex flex-col items-center justify-center py-4">
      {/* Puff of smoke effect */}
      <motion.div
        className="relative"
        initial={{ scale: 0 }}
        animate={{ scale: 1 }}
        transition={{ type: 'spring', damping: 10 }}
      >
        {/* Smoke particles */}
        {[...Array(8)].map((_, i) => (
          <motion.div
            key={i}
            className="absolute w-4 h-4 rounded-full bg-gray-500/30"
            style={{
              top: '50%',
              left: '50%',
            }}
            initial={{
              x: 0,
              y: 0,
              opacity: 1,
              scale: 0,
            }}
            animate={{
              x: Math.cos((i * Math.PI * 2) / 8) * 60,
              y: Math.sin((i * Math.PI * 2) / 8) * 60 - 20,
              opacity: 0,
              scale: [0, 2, 0],
            }}
            transition={{
              duration: 1,
              ease: 'easeOut',
            }}
          />
        ))}

        {/* Gone indicator */}
        <motion.div
          className="text-6xl"
          initial={{ opacity: 0, scale: 0 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ delay: 0.3, type: 'spring', damping: 10 }}
        >
          💨
        </motion.div>
      </motion.div>

      {/* Status text */}
      <motion.div
        className="mt-6 text-center"
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.5 }}
      >
        <span className="text-lg font-medium text-gray-300">{t('{agentName} has been deleted', { agentName })}</span>
        <p className="text-sm text-gray-500 mt-1">{t('Goodbye, friend')}</p>
      </motion.div>
    </div>
  )
}
