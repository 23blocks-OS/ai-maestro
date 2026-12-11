'use client'

import { Terminal, Server, Package, Cloud, Zap, X } from 'lucide-react'
import type { UseCase } from './OnboardingFlow'
import { useT, rich } from '@/lib/i18n'

interface UseCaseSelectorProps {
  onSelect: (useCase: UseCase) => void
  onSkip: () => void
}

export default function UseCaseSelector({ onSelect, onSkip }: UseCaseSelectorProps) {
  const t = useT()
  const useCases = [
    {
      id: 'single-computer' as UseCase,
      icon: Terminal,
      title: t('Single Computer'),
      subtitle: t('Multiple AI agents on one machine'),
      description: t('Run all your AI coding agents (Claude Code, Codex, etc.) on this computer with organized sessions'),
      difficulty: t('Beginner'),
      difficultyColor: 'text-green-400',
      time: t('5 minutes'),
      ideal: [t('Solo developers'), t('Getting started'), t('Simple workflows')],
    },
    {
      id: 'multi-computer' as UseCase,
      icon: Server,
      title: t('Multiple Computers'),
      subtitle: t('Manager/Worker architecture'),
      description: t('Control AI agents across your laptop, desktop, and cloud servers from one dashboard'),
      difficulty: t('Intermediate'),
      difficultyColor: 'text-yellow-400',
      time: t('15 minutes'),
      ideal: [t('Resource distribution'), t('Remote work'), t('Team collaboration')],
    },
    {
      id: 'docker-local' as UseCase,
      icon: Package,
      title: t('Docker Agents (Local)'),
      subtitle: t('Containerized AI agents on this machine'),
      description: t('Run AI agents in Docker containers for isolation and consistent environments'),
      difficulty: t('Intermediate'),
      difficultyColor: 'text-yellow-400',
      time: t('10 minutes'),
      ideal: [t('Environment isolation'), t('Dependency management'), t('Reproducible builds')],
    },
    {
      id: 'docker-hybrid' as UseCase,
      icon: Cloud,
      title: t('Docker Hybrid'),
      subtitle: t('Local + cloud containerized agents'),
      description: t('Some agents in local Docker containers, others on cloud infrastructure'),
      difficulty: t('Advanced'),
      difficultyColor: 'text-orange-400',
      time: t('20 minutes'),
      ideal: [t('Scalable workloads'), t('Platform testing'), t('Cost optimization')],
    },
    {
      id: 'advanced' as UseCase,
      icon: Zap,
      title: t('Advanced Setup'),
      subtitle: t('All features combined'),
      description: t('Mix of local sessions, remote workers, Docker containers, and cloud deployments'),
      difficulty: t('Expert'),
      difficultyColor: 'text-red-400',
      time: t('30+ minutes'),
      ideal: [t('Large teams'), t('Complex workflows'), t('Maximum flexibility')],
    },
  ]

  return (
    <div className="min-h-screen flex flex-col">
      {/* Header */}
      <div className="border-b border-gray-800 bg-gray-900/50 backdrop-blur">
        <div className="max-w-6xl mx-auto px-6 py-8">
          <div className="flex items-start justify-between">
            <div className="flex items-start gap-6">
              {/* Logo */}
              <div className="flex-shrink-0">
                <img
                  src="/logo-constellation.svg"
                  alt={t('AI Maestro Logo')}
                  className="w-20 h-20"
                />
              </div>

              {/* Welcome Text */}
              <div>
                <h1 className="text-3xl font-bold text-white mb-2">{t('Welcome to AI Maestro! 👋')}</h1>
                <p className="text-lg text-gray-300">
                  {t("Let's set up your AI coding workspace in just a few minutes")}
                </p>
                <p className="text-sm text-gray-400 mt-2">
                  {t('Choose the setup that best matches your needs. You can always change this later.')}
                </p>
              </div>
            </div>
            <button
              onClick={onSkip}
              className="text-gray-400 hover:text-gray-300 transition-colors p-2"
              title={t('Skip onboarding')}
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      </div>

      {/* Use Cases Grid */}
      <div className="flex-1 overflow-auto">
        <div className="max-w-6xl mx-auto px-6 py-12">
          <h2 className="text-xl font-semibold text-white mb-6">{t('Choose Your Setup')}</h2>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {useCases.map((useCase) => {
              const Icon = useCase.icon

              return (
                <button
                  key={useCase.id}
                  onClick={() => onSelect(useCase.id)}
                  className="group relative p-6 bg-gray-800/30 border-2 border-gray-700 rounded-xl hover:border-blue-500 hover:bg-gray-800/50 transition-all duration-200 text-left"
                >
                  {/* Icon */}
                  <div className="w-12 h-12 rounded-lg bg-blue-500/10 border border-blue-500/30 flex items-center justify-center mb-4 group-hover:bg-blue-500/20 transition-colors">
                    <Icon className="w-6 h-6 text-blue-400" />
                  </div>

                  {/* Title */}
                  <h3 className="text-lg font-semibold text-white mb-1 group-hover:text-blue-400 transition-colors">
                    {useCase.title}
                  </h3>
                  <p className="text-sm text-gray-400 mb-3">{useCase.subtitle}</p>

                  {/* Description */}
                  <p className="text-sm text-gray-300 mb-4 line-clamp-3">{useCase.description}</p>

                  {/* Metadata */}
                  <div className="space-y-2 mb-4">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-gray-500">{t('Difficulty:')}</span>
                      <span className={`font-medium ${useCase.difficultyColor}`}>
                        {useCase.difficulty}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-gray-500">{t('Setup time:')}</span>
                      <span className="font-medium text-gray-300">{useCase.time}</span>
                    </div>
                  </div>

                  {/* Ideal For */}
                  <div className="border-t border-gray-700 pt-3">
                    <p className="text-xs text-gray-500 mb-2">{t('Ideal for:')}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {useCase.ideal.map((tag, index) => (
                        <span
                          key={index}
                          className="text-xs px-2 py-1 bg-gray-700/50 text-gray-300 rounded"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Hover Arrow */}
                  <div className="absolute top-6 right-6 opacity-0 group-hover:opacity-100 transition-opacity">
                    <div className="w-8 h-8 rounded-full bg-blue-500 flex items-center justify-center">
                      <svg
                        className="w-4 h-4 text-white"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M9 5l7 7-7 7"
                        />
                      </svg>
                    </div>
                  </div>
                </button>
              )
            })}
          </div>

          {/* Help Text */}
          <div className="mt-8 p-4 bg-blue-500/5 border border-blue-500/20 rounded-lg">
            <p className="text-sm text-gray-300">
              {rich(t("{strong} Start with {button} - it's the easiest way to get started. You can always expand to multiple computers or Docker later."), {
                strong: <strong className="text-blue-400">{t('Not sure which to choose?')}</strong>,
                button: (
                  <button
                    onClick={() => onSelect('single-computer')}
                    className="text-blue-400 hover:text-blue-300 underline"
                  >
                    {t('Single Computer')}
                  </button>
                ),
              })}
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
