'use client'

import { serverText } from '@/lib/server-text'
import { useState, useEffect } from 'react'
import { X, Check, AlertCircle, Terminal, AlertTriangle } from 'lucide-react'
import CreateAgentAnimation from '../CreateAgentAnimation'
import DirectoryPicker from '../DirectoryPicker'
import { useT, rich } from '@/lib/i18n'
import { copyText } from '@/lib/copy-text'

interface FirstAgentWizardProps {
  onComplete: () => void
  onCancel: () => void
}

export default function FirstAgentWizard({ onComplete, onCancel }: FirstAgentWizardProps) {
  const t = useT()
  const [step, setStep] = useState<'name' | 'directory' | 'creating' | 'success'>('name')
  const [programWarning, setProgramWarning] = useState('')
  // Where the agent's folder ended up, and anything to know about it (WSL)
  const [folderNotes, setFolderNotes] = useState<{ workingDirectory?: string; warnings?: string[]; windowsPath?: string } | null>(null)
  const [agentName, setAgentName] = useState('')
  const [workingDirectory, setWorkingDirectory] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [animationPhase, setAnimationPhase] = useState<'naming' | 'preparing' | 'creating' | 'ready' | 'error'>('creating')
  const [animationProgress, setAnimationProgress] = useState(0)

  const validateAgentName = (name: string): boolean => {
    // Must be alphanumeric with hyphens/underscores
    const isValid = /^[a-zA-Z0-9_-]+$/.test(name)
    if (!isValid) {
      setError(t('Agent name can only contain letters, numbers, dashes, and underscores'))
      return false
    }

    // Should have at least 2 hyphens for proper hierarchy
    const parts = name.split('-')
    if (parts.length < 3) {
      setError(t('For best organization, use format: level1-level2-name (e.g., apps-todo-frontend)'))
      // Warning but allow
    }

    setError(null)
    return true
  }

  const handleNameNext = () => {
    if (!agentName.trim()) {
      setError(t('Please enter an agent name'))
      return
    }

    if (validateAgentName(agentName)) {
      setStep('directory')
    }
  }

  const handleDirectoryNext = () => {
    setStep('creating')
    handleCreateAgent()
  }

  const handleCreateAgent = async () => {
    setCreating(true)
    setError(null)
    setAnimationPhase('preparing')
    setAnimationProgress(10)

    // Animate preparing phase
    const prepareInterval = setInterval(() => {
      setAnimationProgress(prev => Math.min(prev + 5, 30))
    }, 100)

    try {
      // Transition to creating phase
      setTimeout(() => {
        clearInterval(prepareInterval)
        setAnimationPhase('creating')
        setAnimationProgress(40)
      }, 800)

      const response = await fetch('/api/sessions/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: agentName,
          workingDirectory: workingDirectory || undefined,
        }),
      })

      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(data.message || data.error || t('Failed to create agent'))
      }
      // The agent was created but its program did not start — the pane is a
      // bare shell. This is the first agent someone ever makes, so it is the
      // worst possible place to stay silent about it: #426 was reported by a
      // user in exactly this position, whose first message was executed by bash.
      if (data?.programStarted === false && data?.programError) {
        setProgramWarning(data.programError)
      }
      setFolderNotes({ workingDirectory: data.workingDirectory, warnings: data.warnings, windowsPath: data.windowsPath })

      // Animate completion
      setAnimationProgress(80)
      await new Promise(resolve => setTimeout(resolve, 500))

      setAnimationPhase('ready')
      setAnimationProgress(100)

      // Short delay to show the celebration
      await new Promise(resolve => setTimeout(resolve, 1500))

      setStep('success')
    } catch (err) {
      clearInterval(prepareInterval)
      setAnimationPhase('error')
      setError(err instanceof Error ? err.message : t('Failed to create agent'))
      // Return to directory step after showing error animation
      setTimeout(() => {
        setStep('directory')
      }, 2000)
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-950 p-6">
      <div className="w-full max-w-2xl bg-gray-900 border border-gray-800 rounded-xl shadow-2xl">
        {/* Header */}
        <div className="border-b border-gray-800 p-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              {/* Logo */}
              <img
                src="/logo-constellation.svg"
                alt={t('AI Maestro Logo')}
                className="w-12 h-12"
              />
              <div>
                <h2 className="text-2xl font-bold text-white mb-1">{t('Create Your First AI Agent')}</h2>
                <p className="text-sm text-gray-400">
                  {step === 'name' && t('Step 1: Choose a name')}
                  {step === 'directory' && t('Step 2: Set working directory (optional)')}
                  {step === 'creating' && t('Creating your agent...')}
                  {step === 'success' && t('Success!')}
                </p>
              </div>
            </div>
            <button
              onClick={onCancel}
              className="text-gray-400 hover:text-white transition-colors p-2"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="p-6">
          {step === 'name' && (
            <div className="space-y-6">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  {t('Agent Name')}{' '}<span className="text-red-400">*</span>
                </label>
                <input
                  type="text"
                  value={agentName}
                  onChange={(e) => setAgentName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && agentName.trim()) {
                      handleNameNext()
                    }
                  }}
                  placeholder="project-category-name"
                  className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-blue-500 transition-colors"
                  autoFocus
                />
                <p className="mt-2 text-xs text-gray-400">
                  {rich(t('Use format: {code}'), { code: <code className="bg-gray-800 px-2 py-0.5 rounded">level1-level2-name</code> })}
                </p>
              </div>

              <div className="p-4 bg-blue-500/5 border border-blue-500/20 rounded-lg">
                <h3 className="text-sm font-medium text-blue-400 mb-2">{t('Examples of good names:')}</h3>
                <ul className="space-y-1 text-sm text-gray-300">
                  <li><code className="bg-gray-800 px-2 py-0.5 rounded">clients-acme-frontend</code></li>
                  <li><code className="bg-gray-800 px-2 py-0.5 rounded">personal-blog-writer</code></li>
                  <li><code className="bg-gray-800 px-2 py-0.5 rounded">apps-todo-backend</code></li>
                </ul>
              </div>

              {error && (
                <div className="flex items-start gap-2 p-3 bg-yellow-500/10 border border-yellow-500/30 rounded-lg">
                  <AlertCircle className="w-5 h-5 text-yellow-400 flex-shrink-0 mt-0.5" />
                  <p className="text-sm text-yellow-300">{serverText(error)}</p>
                </div>
              )}
            </div>
          )}

          {step === 'directory' && (
            <div className="space-y-6">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  {t('Working Directory (optional)')}
                </label>
                <DirectoryPicker value={workingDirectory} onChange={setWorkingDirectory} />
                <p className="mt-2 text-xs text-gray-400">
                  {rich(t('This is where the AI agent will work. Pick nothing and it gets its own folder, {code}.'), { code: <code className="text-gray-300">~/agents/{agentName}</code> })}
                  {workingDirectory && (
                    <button onClick={() => setWorkingDirectory('')} className="ml-2 underline text-gray-300 hover:text-white">{t('Use its own folder instead')}</button>
                  )}
                </p>
              </div>

              <div className="p-4 bg-gray-800/30 border border-gray-700 rounded-lg">
                <h3 className="text-sm font-medium text-white mb-2">{t('Your agent will be created:')}</h3>
                <div className="space-y-2 text-sm">
                  <div className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-green-400" />
                    <span className="text-gray-300">
                      {rich(t('Name: {code}'), { code: <code className="bg-gray-900 px-2 py-0.5 rounded text-blue-400">{agentName}</code> })}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-green-400" />
                    <span className="text-gray-300">
                      {rich(t('Directory: {code}'), { code: <code className="bg-gray-900 px-2 py-0.5 rounded text-blue-400">
                        {workingDirectory || `~/agents/${agentName}`}
                      </code> })}
                    </span>
                  </div>
                </div>
              </div>

              {error && (
                <div className="flex items-start gap-2 p-3 bg-red-500/10 border border-red-500/30 rounded-lg">
                  <AlertCircle className="w-5 h-5 text-red-400 flex-shrink-0 mt-0.5" />
                  <p className="text-sm text-red-300">{serverText(error)}</p>
                </div>
              )}
            </div>
          )}

          {step === 'creating' && (
            <CreateAgentAnimation
              phase={animationPhase}
              agentName={agentName}
              progress={animationProgress}
            />
          )}

          {step === 'success' && (
            <div className="flex flex-col items-center justify-center py-8">
              {/* Animated success header */}
              <div className="text-center mb-6">
                <div className="text-6xl mb-4">🤖</div>
                <h3 className="text-2xl font-bold text-white mb-2">
                  {rich(t('Welcome to the team, {name}!'), { name: <span className="text-green-400">{agentName}</span> })}
                </h3>
                <p className="text-gray-400">
                  {programWarning ? t('Your agent was created, but its AI program did not start') : t('Your new AI companion is ready to help you build amazing things')}
                </p>
              </div>

              {/* The agent exists but its pane is a bare shell. Saying so here
                  is the whole point of #441: this is someone's FIRST agent, and
                  the reporter of #426 was in exactly this position — their first
                  message to it was executed by bash. */}
              {folderNotes?.workingDirectory && (
                <div className="w-full mb-5 rounded-xl border border-gray-700 bg-gray-800/40 p-4 text-left space-y-2">
                  <p className="text-xs text-gray-400">
                    {rich(t('It works in {code}'), { code: <code className="text-gray-200">{folderNotes.workingDirectory}</code> })}
                  </p>
                  {folderNotes.warnings?.map((w, i) => (
                    <p key={i} className="text-xs text-amber-200/90 leading-relaxed">{w}</p>
                  ))}
                  {folderNotes.windowsPath && (
                    <div className="text-xs">
                      <p className="text-gray-400 mb-1">{t("To open its files from Windows, paste this into File Explorer's address bar:")}</p>
                      <div className="flex items-center gap-2">
                        <code className="font-mono text-gray-200 bg-gray-900/70 rounded px-2 py-1 truncate">{folderNotes.windowsPath}</code>
                        <button
                          onClick={() => copyText(folderNotes.windowsPath || '').catch(() => {})}
                          className="px-2 py-1 rounded bg-gray-700 hover:bg-gray-600 text-gray-200 flex-shrink-0"
                        >{t('Copy')}</button>
                      </div>
                    </div>
                  )}
                </div>
              )}
              {programWarning && (
                <div className="w-full mb-5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
                  <h4 className="text-sm font-semibold text-amber-300 mb-2 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4" />
                    {t('The AI program did not start')}
                  </h4>
                  <p className="text-xs text-amber-200/80 leading-relaxed mb-2">{programWarning}</p>
                  <p className="text-xs text-amber-200/60 leading-relaxed">
                    {t("The agent's terminal is at a shell prompt. Anything you send it now would be run as a shell command instead of read — open the terminal and start the program there first.")}
                  </p>
                </div>
              )}

              <div className="w-full p-5 bg-gradient-to-br from-green-500/10 to-blue-500/10 border border-green-500/20 rounded-xl">
                <h4 className="text-sm font-medium text-green-400 mb-4 flex items-center gap-2">
                  <Check className="w-4 h-4" />
                  {t('Quick Start Guide')}
                </h4>
                <ol className="space-y-3 text-sm text-gray-300">
                  <li className="flex items-start gap-3">
                    <span className="flex-shrink-0 w-6 h-6 rounded-full bg-blue-500/20 text-blue-400 flex items-center justify-center text-xs font-bold">1</span>
                    <span>{rich(t('Find {code} in the sidebar'), { code: <code className="bg-gray-800 px-2 py-0.5 rounded text-blue-400">{agentName}</code> })}</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="flex-shrink-0 w-6 h-6 rounded-full bg-blue-500/20 text-blue-400 flex items-center justify-center text-xs font-bold">2</span>
                    <span>{t('Click to open the terminal')}</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="flex-shrink-0 w-6 h-6 rounded-full bg-blue-500/20 text-blue-400 flex items-center justify-center text-xs font-bold">3</span>
                    <span>{rich(t('Run {code} or your favorite AI tool'), { code: <code className="bg-gray-800 px-2 py-0.5 rounded">claude</code> })}</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="flex-shrink-0 w-6 h-6 rounded-full bg-blue-500/20 text-blue-400 flex items-center justify-center text-xs font-bold">4</span>
                    <span>{t('Start building something awesome! 🚀')}</span>
                  </li>
                </ol>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-gray-800 p-6 flex items-center justify-between">
          {step === 'name' && (
            <>
              <button
                onClick={onCancel}
                className="px-4 py-2 text-sm font-medium text-gray-300 hover:text-white transition-colors"
              >
                {t('Cancel')}
              </button>
              <button
                onClick={handleNameNext}
                disabled={!agentName.trim()}
                className="px-6 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg transition-colors text-sm font-medium"
              >
                {t('Next')}
              </button>
            </>
          )}

          {step === 'directory' && (
            <>
              <button
                onClick={() => setStep('name')}
                className="px-4 py-2 text-sm font-medium text-gray-300 hover:text-white transition-colors"
              >
                {t('Back')}
              </button>
              <button
                onClick={handleDirectoryNext}
                disabled={creating}
                className="px-6 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg transition-colors text-sm font-medium"
              >
                {t('Create Agent')}
              </button>
            </>
          )}

          {step === 'success' && (
            <button
              onClick={onComplete}
              className="ml-auto px-6 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg transition-colors text-sm font-medium"
            >
              {t('Done')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
