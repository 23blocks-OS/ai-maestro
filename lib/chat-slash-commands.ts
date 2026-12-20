/**
 * The Claude Code slash commands the chat composer offers when the text starts with "/". Only the ones that work
 * from a chat, checked on Claude Code 2.1.347 in a real pane (docs/CHAT-ARCHITECTURE.md, "Slash commands"):
 * left out are /cost (now /usage), /status and /resume, which open a panel or picker that holds the keyboard
 * until Esc is pressed in the terminal, so every chat message after them is lost.
 */
import { msg } from '@/lib/i18n/languages'
import { matchProgramName } from '@/lib/program-names'

export interface SlashCommand {
  name: string
  description: string
}

export const CHAT_SLASH_COMMANDS: SlashCommand[] = [
  { name: '/compact', description: msg('Summarize the conversation to free context') },
  { name: '/context', description: msg('Show what fills the context') },
  { name: '/clear', description: msg('Start a new conversation') },
  // /model opens a numbered menu, which the chat shows as a card (renderer 3); /login was not run in the check
  { name: '/model', description: msg('Switch model: opens a menu, answer it in the card or the terminal') },
  { name: '/login', description: msg('Sign in to Claude (opens a menu in the terminal)') },
]

/** The commands to offer for this composer text, or none: only for Claude Code, only while the text is "/" and a name */
export function slashMenuItems(input: string, program?: string | null): SlashCommand[] {
  if (matchProgramName(program || '')?.kind !== 'claude') return []
  if (!/^\/\S*$/.test(input)) return []
  const typed = input.toLowerCase()
  // A complete name closes the menu, so the next Enter sends it
  return CHAT_SLASH_COMMANDS.filter(c => c.name.startsWith(typed) && c.name !== typed)
}
