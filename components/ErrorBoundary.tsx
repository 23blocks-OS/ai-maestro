'use client'

import React from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { getT } from '@/lib/i18n'

interface ErrorBoundaryProps {
  children: React.ReactNode
  fallbackLabel?: string
}

interface ErrorBoundaryState {
  hasError: boolean
  error: Error | null
}

export default class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error(`[ErrorBoundary${this.props.fallbackLabel ? `: ${this.props.fallbackLabel}` : ''}]`, error, errorInfo)
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: null })
  }

  render() {
    const t = getT()
    if (this.state.hasError) {
      const label = this.props.fallbackLabel || t('This section')

      return (
        <div className="flex flex-col items-center justify-center h-full p-6 text-center">
          <div className="w-12 h-12 rounded-full bg-red-900/30 flex items-center justify-center mb-3">
            <AlertTriangle className="w-6 h-6 text-red-400" />
          </div>
          <p className="text-sm text-gray-300 mb-1">{t('{label} encountered an error', { label })}</p>
          <p className="text-xs text-gray-500 mb-4 max-w-xs truncate">
            {this.state.error?.message || t('Unknown error')}
          </p>
          <button
            onClick={this.handleRetry}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-gray-700 text-gray-300 rounded hover:bg-gray-600 transition-colors"
          >
            <RefreshCw className="w-3 h-3" />
            {t('Retry')}
          </button>
        </div>
      )
    }

    return this.props.children
  }
}
