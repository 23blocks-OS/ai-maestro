import { msg } from '@/lib/i18n/languages'

/** A message's priority and type in words: t(MESSAGE_WORDS[value] ?? value). The values themselves are data. */
export const MESSAGE_WORDS: Record<string, string> = {
  low: msg('low'),
  normal: msg('normal'),
  high: msg('high'),
  urgent: msg('urgent'),
  request: msg('request'),
  response: msg('response'),
  notification: msg('notification'),
  update: msg('update'),
}
