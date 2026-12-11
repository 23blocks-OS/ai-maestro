'use client'

import { useState } from 'react'
import { ArrowLeft, Check, Server, Network, Shield, Play, Book, RefreshCw } from 'lucide-react'
import { useT, rich } from '@/lib/i18n'

interface MultiComputerGuideProps {
  onBack: () => void
  onComplete: () => void
}

export default function MultiComputerGuide({ onBack, onComplete }: MultiComputerGuideProps) {
  const t = useT()
  const [currentStep, setCurrentStep] = useState(0)

  const steps = [
    {
      title: t('Welcome to Multi-Computer Setup'),
      icon: Network,
      content: (
        <div className="space-y-4">
          <p className="text-lg text-gray-300">
            {t('Connect your AI Maestro instances into a peer mesh network - share agents seamlessly across all your computers.')}
          </p>

          <div className="p-4 bg-blue-500/5 border border-blue-500/20 rounded-lg">
            <h3 className="font-medium text-blue-400 mb-2">{t("What you'll get:")}</h3>
            <ul className="space-y-2 text-sm text-gray-300">
              <li className="flex items-start gap-2">
                <Check className="w-4 h-4 text-green-400 mt-0.5 flex-shrink-0" />
                <span>{t('View and manage agents from any connected computer')}</span>
              </li>
              <li className="flex items-start gap-2">
                <Check className="w-4 h-4 text-green-400 mt-0.5 flex-shrink-0" />
                <span>{t('Laptop, desktop, cloud servers - all interconnected as peers')}</span>
              </li>
              <li className="flex items-start gap-2">
                <Check className="w-4 h-4 text-green-400 mt-0.5 flex-shrink-0" />
                <span>{t('Automatic peer discovery - add once, both sides sync')}</span>
              </li>
              <li className="flex items-start gap-2">
                <Check className="w-4 h-4 text-green-400 mt-0.5 flex-shrink-0" />
                <span>{t('Secure communication via Tailscale VPN')}</span>
              </li>
            </ul>
          </div>

          <div className="p-4 bg-gray-800/30 border border-gray-700 rounded-lg">
            <h3 className="font-medium text-white mb-2">{t('Mesh Network Architecture:')}</h3>
            <div className="space-y-3 text-sm">
              <div className="p-3 bg-gray-900/50 rounded-lg">
                <div className="flex items-center justify-center gap-4 text-xs text-gray-400 mb-3">
                  <div className="flex flex-col items-center">
                    <div className="w-10 h-10 rounded-lg bg-blue-500/20 border border-blue-500/40 flex items-center justify-center mb-1">
                      <Server className="w-5 h-5 text-blue-400" />
                    </div>
                    <span>MacBook</span>
                  </div>
                  <div className="flex-1 border-t border-dashed border-gray-600 relative">
                    <RefreshCw className="w-3 h-3 text-green-400 absolute -top-1.5 left-1/2 -translate-x-1/2 bg-gray-900" />
                  </div>
                  <div className="flex flex-col items-center">
                    <div className="w-10 h-10 rounded-lg bg-green-500/20 border border-green-500/40 flex items-center justify-center mb-1">
                      <Server className="w-5 h-5 text-green-400" />
                    </div>
                    <span>Mac Mini</span>
                  </div>
                  <div className="flex-1 border-t border-dashed border-gray-600 relative">
                    <RefreshCw className="w-3 h-3 text-green-400 absolute -top-1.5 left-1/2 -translate-x-1/2 bg-gray-900" />
                  </div>
                  <div className="flex flex-col items-center">
                    <div className="w-10 h-10 rounded-lg bg-purple-500/20 border border-purple-500/40 flex items-center justify-center mb-1">
                      <Server className="w-5 h-5 text-purple-400" />
                    </div>
                    <span>{t('Cloud')}</span>
                  </div>
                </div>
                <p className="text-center text-gray-400 text-xs">
                  {t('Every node is equal - no central server required')}
                </p>
              </div>
              <p className="text-gray-400">
                {t('Each computer runs AI Maestro and can see agents on all connected peers. Add a host once, and both sides automatically discover each other.')}
              </p>
            </div>
          </div>
        </div>
      ),
    },
    {
      title: t('Setup Tailscale VPN'),
      icon: Shield,
      content: (
        <div className="space-y-4">
          <p className="text-lg text-gray-300">
            {t('Tailscale creates a secure VPN mesh network between your computers, making peer connections safe and simple.')}
          </p>

          <div className="p-4 bg-yellow-500/5 border border-yellow-500/20 rounded-lg">
            <h3 className="font-medium text-yellow-400 mb-2">{t('Why Tailscale?')}</h3>
            <ul className="space-y-2 text-sm text-gray-300">
              <li className="flex items-start gap-2">
                <Shield className="w-4 h-4 text-yellow-400 mt-0.5 flex-shrink-0" />
                <span>{t('End-to-end encryption - your data stays private')}</span>
              </li>
              <li className="flex items-start gap-2">
                <Shield className="w-4 h-4 text-yellow-400 mt-0.5 flex-shrink-0" />
                <span>{t('Works behind NAT/firewalls - no port forwarding needed')}</span>
              </li>
              <li className="flex items-start gap-2">
                <Shield className="w-4 h-4 text-yellow-400 mt-0.5 flex-shrink-0" />
                <span>{t('Free for personal use (up to 100 devices)')}</span>
              </li>
            </ul>
          </div>

          <div className="p-4 bg-gray-800/50 border border-gray-700 rounded-lg">
            <h3 className="font-medium text-white mb-3">{t('Installation Steps:')}</h3>
            <ol className="space-y-3 text-sm text-gray-300 list-decimal list-inside">
              <li>
                {rich(t('Visit {a}'), { a: <a href="https://tailscale.com/download" target="_blank" rel="noopener noreferrer" className="text-blue-400 hover:text-blue-300 underline">tailscale.com/download</a> })}
              </li>
              <li>{rich(t('Install on {strong} you want to connect'), { strong: <strong>{t('all computers')}</strong> })}</li>
              <li>{t('Sign in with your account (same account on all devices)')}</li>
              <li>{rich(t('Verify connection: {code}'), { code: <code className="bg-gray-900 px-2 py-0.5 rounded text-blue-400">tailscale status</code> })}</li>
            </ol>
          </div>

          <div className="p-4 bg-blue-500/5 border border-blue-500/20 rounded-lg">
            <p className="text-sm text-blue-400 font-medium mb-2">{t('Pro Tip:')}</p>
            <p className="text-sm text-gray-300">
              {rich(t("After setup, each computer gets a unique Tailscale IP (e.g., {code}). You'll use these IPs to connect your AI Maestro instances."), { code: <code className="bg-gray-900 px-2 py-0.5 rounded text-blue-400">100.x.x.x</code> })}
            </p>
          </div>
        </div>
      ),
    },
    {
      title: t('Install AI Maestro on Each Computer'),
      icon: Server,
      content: (
        <div className="space-y-4">
          <p className="text-lg text-gray-300">
            {t('Each computer in your mesh needs its own AI Maestro instance. The setup is identical on every machine.')}
          </p>

          <div className="p-4 bg-gray-800/50 border border-gray-700 rounded-lg">
            <h3 className="font-medium text-white mb-3">{t('On each computer:')}</h3>
            <ol className="space-y-3 text-sm text-gray-300 list-decimal list-inside">
              <li>
                {rich(t('Clone AI Maestro: {code}'), { code: <code className="bg-gray-900 px-2 py-0.5 rounded text-blue-400">git clone [repo]</code> })}
              </li>
              <li>
                {rich(t('Install dependencies: {code}'), { code: <code className="bg-gray-900 px-2 py-0.5 rounded text-blue-400">yarn install</code> })}
              </li>
              <li>
                {rich(t('Build the project: {code}'), { code: <code className="bg-gray-900 px-2 py-0.5 rounded text-blue-400">yarn build</code> })}
              </li>
              <li>
                {rich(t('Start AI Maestro: {code}'), { code: <code className="bg-gray-900 px-2 py-0.5 rounded text-blue-400">yarn start</code> })}
              </li>
              <li>
                {rich(t('Keep it running: Use {code} or {code2} for persistence'), { code: <code className="bg-gray-900 px-2 py-0.5 rounded text-blue-400">pm2</code>, code2: <code className="bg-gray-900 px-2 py-0.5 rounded text-blue-400">systemd</code> })}
              </li>
            </ol>
          </div>

          <div className="p-4 bg-green-500/5 border border-green-500/20 rounded-lg">
            <h3 className="font-medium text-green-400 mb-2">{t("Verify It's Running:")}</h3>
            <p className="text-sm text-gray-300 mb-2">
              {t('On each machine, check:')}
            </p>
            <code className="block bg-gray-900 px-3 py-2 rounded text-sm text-blue-400">
              curl http://localhost:23000/api/sessions
            </code>
            <p className="text-xs text-gray-400 mt-2">
              {t('Should return JSON list of tmux sessions on that machine')}
            </p>
          </div>

          <div className="p-4 bg-blue-500/5 border border-blue-500/20 rounded-lg">
            <p className="text-sm text-blue-400 font-medium mb-1">{t('Same setup everywhere:')}</p>
            <p className="text-sm text-gray-300">
              {t('Unlike traditional setups, there\'s no "server" vs "client" distinction. Every AI Maestro instance is a full peer that can connect to any other.')}
            </p>
          </div>
        </div>
      ),
    },
    {
      title: t('Connect Your Peers'),
      icon: Play,
      content: (
        <div className="space-y-4">
          <p className="text-lg text-gray-300">
            {t('Add a peer from any computer - both sides will automatically discover each other.')}
          </p>

          <div className="p-6 bg-gradient-to-br from-blue-500/10 to-purple-500/10 border border-blue-500/30 rounded-lg">
            <h3 className="font-medium text-white mb-3">{t('Connect Two Computers:')}</h3>

            <div className="space-y-3">
              <div className="p-3 bg-gray-900/50 rounded-lg">
                <h4 className="text-sm font-medium text-blue-400 mb-2">{t("1. Get the Peer's Tailscale IP")}</h4>
                <p className="text-sm text-gray-300 mb-2">{t('On the remote computer, run:')}</p>
                <code className="block bg-gray-900 px-3 py-2 rounded text-sm text-blue-400">
                  tailscale ip -4
                </code>
                <p className="text-xs text-gray-400 mt-1">{rich(t('Example: {code}'), { code: <code>100.64.0.2</code> })}</p>
              </div>

              <div className="p-3 bg-gray-900/50 rounded-lg">
                <h4 className="text-sm font-medium text-blue-400 mb-2">{t('2. Open Settings → Hosts')}</h4>
                <p className="text-sm text-gray-300">
                  {rich(t('From any AI Maestro dashboard, click {strong} → {strong2} tab'), { strong: <strong>{t('Settings')}</strong>, strong2: <strong>{t('Hosts')}</strong> })}
                </p>
              </div>

              <div className="p-3 bg-gray-900/50 rounded-lg">
                <h4 className="text-sm font-medium text-blue-400 mb-2">{t('3. Add the Peer')}</h4>
                <p className="text-sm text-gray-300 mb-2">
                  {rich(t('Enter the URL: {code}'), { code: <code className="bg-gray-900 px-2 py-0.5 rounded text-blue-400">http://100.64.0.2:23000</code> })}
                </p>
                <p className="text-xs text-gray-400">
                  {t('AI Maestro will verify the connection and exchange peer info')}
                </p>
              </div>

              <div className="p-3 bg-green-500/10 border border-green-500/30 rounded-lg">
                <h4 className="text-sm font-medium text-green-400 mb-2">{t('4. Automatic Sync!')}</h4>
                <p className="text-sm text-gray-300">
                  {t('Both computers now see each other. Add a third peer from any node - it automatically propagates to all connected peers.')}
                </p>
              </div>
            </div>
          </div>

          <div className="p-4 bg-gray-800/30 border border-gray-700 rounded-lg">
            <h3 className="font-medium text-white mb-2">{t('What happens:')}</h3>
            <ol className="space-y-2 text-sm text-gray-300 list-decimal list-inside">
              <li>{t('Agents from all peers appear in your sidebar with host badges')}</li>
              <li>{t('Click any agent to open its terminal (works across all peers)')}</li>
              <li>{t('Create agents on any connected peer from your dashboard')}</li>
              <li>{t('The mesh grows automatically as peers share their connections')}</li>
            </ol>
          </div>

          <div className="p-4 bg-blue-500/5 border border-blue-500/20 rounded-lg">
            <p className="text-sm text-blue-400 font-medium mb-2">{t('Need More Help?')}</p>
            <p className="text-sm text-gray-300">
              {rich(t('Read the full setup tutorial in {a} for detailed instructions, troubleshooting, and advanced configurations.'), { a: <a
                href="https://github.com/23blocks-OS/ai-maestro/blob/main/docs/SETUP-TUTORIAL.md"
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-400 hover:text-blue-300 underline"
              >
                SETUP-TUTORIAL.md
              </a> })}
            </p>
          </div>
        </div>
      ),
    },
  ]

  const handleNext = () => {
    if (currentStep < steps.length - 1) {
      setCurrentStep(currentStep + 1)
    }
  }

  const handlePrevious = () => {
    if (currentStep > 0) {
      setCurrentStep(currentStep - 1)
    }
  }

  const currentStepData = steps[currentStep]
  const StepIcon = currentStepData.icon

  return (
    <div className="min-h-screen flex flex-col bg-gray-950">
      {/* Header */}
      <div className="border-b border-gray-800 bg-gray-900/50 backdrop-blur">
        <div className="max-w-4xl mx-auto px-6 py-4">
          <button
            onClick={onBack}
            className="flex items-center gap-2 text-gray-400 hover:text-white transition-colors mb-4"
          >
            <ArrowLeft className="w-4 h-4" />
            {t('Back to use cases')}
          </button>

          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-green-500/10 border border-green-500/30 flex items-center justify-center">
                <Network className="w-5 h-5 text-green-400" />
              </div>
              <div>
                <h1 className="text-2xl font-bold text-white">{t('Multi-Computer Setup')}</h1>
                <p className="text-sm text-gray-400">{t('Connect your machines into a peer mesh network')}</p>
              </div>
            </div>

            {/* Progress */}
            <div className="flex items-center gap-2">
              {steps.map((_, index) => (
                <div
                  key={index}
                  className={`h-2 w-12 rounded-full transition-colors ${
                    index <= currentStep ? 'bg-green-500' : 'bg-gray-700'
                  }`}
                />
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto">
        <div className="max-w-4xl mx-auto px-6 py-12">
          {/* Step Header */}
          <div className="flex items-center gap-3 mb-6">
            <div className="w-12 h-12 rounded-lg bg-gray-800 border border-gray-700 flex items-center justify-center">
              <StepIcon className="w-6 h-6 text-green-400" />
            </div>
            <div>
              <p className="text-sm text-gray-400">{t('Step {currentStep} of {n}', { currentStep: currentStep + 1, n: steps.length })}</p>
              <h2 className="text-xl font-semibold text-white">{currentStepData.title}</h2>
            </div>
          </div>

          {/* Step Content */}
          <div className="mb-8">{currentStepData.content}</div>

          {/* Navigation */}
          <div className="flex items-center justify-between pt-6 border-t border-gray-800">
            <button
              onClick={handlePrevious}
              disabled={currentStep === 0}
              className="px-4 py-2 text-sm font-medium text-gray-300 hover:text-white disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {t('Previous')}
            </button>

            <div className="flex items-center gap-3">
              {currentStep === steps.length - 1 ? (
                <>
                  <a
                    href="https://github.com/23blocks-OS/ai-maestro/blob/main/docs/SETUP-TUTORIAL.md"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-gray-300 hover:text-white transition-colors"
                  >
                    <Book className="w-4 h-4" />
                    {t('Read Full Guide')}
                  </a>
                  <button
                    onClick={onComplete}
                    className="px-6 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg transition-colors text-sm font-medium"
                  >
                    {t('Complete Onboarding')}
                  </button>
                </>
              ) : (
                <button
                  onClick={handleNext}
                  className="px-6 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg transition-colors text-sm font-medium"
                >
                  {t('Next Step')}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
