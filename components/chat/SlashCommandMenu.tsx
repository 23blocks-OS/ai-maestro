'use client'

import { useState, type KeyboardEvent } from 'react'
import { useT } from '@/lib/i18n'
import { slashMenuItems, type SlashCommand } from '@/lib/chat-slash-commands'

/**
 * The slash menu of one chat composer (ChatView and MobileChatView). Picking a command only puts it in the box;
 * sending is the composer's own send (chat:send). onKeyDown returns true when the menu took the key.
 */
export function useSlashMenu(input: string, setInput: (text: string) => void, program?: string | null) {
  const [sel, setSel] = useState({ input: '', index: 0 })
  const [dismissed, setDismissed] = useState<string | null>(null)
  const items = dismissed === input ? [] : slashMenuItems(input, program)
  const index = sel.input === input ? Math.min(sel.index, items.length - 1) : 0
  const pick = (c: SlashCommand) => setInput(c.name)

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (items.length === 0) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setSel({ input, index: (index + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length })
    } else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
      e.preventDefault()
      pick(items[index])
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setDismissed(input)
    } else {
      return false
    }
    return true
  }

  return { items, index, pick, onKeyDown }
}

export default function SlashCommandMenu({ items, index, onPick }: { items: SlashCommand[]; index: number; onPick: (c: SlashCommand) => void }) {
  const t = useT()
  if (items.length === 0) return null
  return (
    <div role="listbox" aria-label={t('Slash commands')} className="mb-2 rounded-lg border border-gray-700 bg-gray-900 overflow-hidden">
      {items.map((c, i) => (
        <div
          key={c.name}
          role="option"
          aria-selected={i === index}
          // Keep the focus (and a phone's keyboard) in the text box
          onMouseDown={e => e.preventDefault()}
          onClick={() => onPick(c)}
          className={`px-3 py-2 cursor-pointer flex flex-wrap items-baseline gap-x-3 text-sm ${i === index ? 'bg-gray-700' : 'hover:bg-gray-800'}`}
        >
          <span className="font-mono text-blue-300">{c.name}</span>
          <span className="text-xs text-gray-400">{t(c.description)}</span>
        </div>
      ))}
    </div>
  )
}
