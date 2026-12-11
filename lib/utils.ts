import { getT } from '@/lib/i18n/languages'
export function formatDistanceToNow(date: string | Date): string {
  const t = getT()
  const now = new Date()
  const past = new Date(date)
  const diffMs = now.getTime() - past.getTime()

  const seconds = Math.floor(diffMs / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)

  if (seconds < 60) return t('just now')
  if (minutes < 60) return t('{n}m ago', { n: minutes })
  if (hours < 24) return t('{n}h ago', { n: hours })
  if (days < 7) return t('{n}d ago', { n: days })

  return past.toLocaleDateString(t.locale())
}

export function cn(...classes: (string | undefined | null | false)[]): string {
  return classes.filter(Boolean).join(' ')
}

export function debounce<T extends (...args: any[]) => any>(
  func: T,
  wait: number
): (...args: Parameters<T>) => void {
  let timeout: NodeJS.Timeout | null = null

  return function executedFunction(...args: Parameters<T>) {
    const later = () => {
      timeout = null
      func(...args)
    }

    if (timeout) clearTimeout(timeout)
    timeout = setTimeout(later, wait)
  }
}