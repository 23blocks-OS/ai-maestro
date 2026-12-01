/**
 * One check before any chat line is typed into a pane, shared by the dashboard chat (server.mjs) and the REST chat
 * (services/agents-chat-service.ts). Each used to guard one danger only: a shell runs the text (#426), and Enter on
 * a live permission menu answers it.
 */
import { describe, it, expect } from 'vitest'
import { chatPreflight, paneShowsPermission, BARE_SHELL_MESSAGE, PERMISSION_PENDING_MESSAGE } from '@/lib/chat-verify.mjs'

const claudeMenu = [
  'Bash command', '  rm -rf build', 'Do you want to proceed?', '❯ 1. Yes', '  2. No', '', 'Esc to cancel',
].join('\n')

describe('chatPreflight', () => {
  it('refuses a pane at a shell', () => {
    expect(chatPreflight({ atShell: true, paneText: '', program: 'claude' })).toBe(BARE_SHELL_MESSAGE)
  })

  it('refuses a pane that shows a live permission menu', () => {
    expect(chatPreflight({ atShell: false, paneText: claudeMenu, program: 'claude' })).toBe(PERMISSION_PENDING_MESSAGE)
  })

  it('lets a normal prompt through', () => {
    expect(chatPreflight({ atShell: false, paneText: '> \n  ? for shortcuts', program: 'claude' })).toBeNull()
  })

  it('an unreadable pane is not a prompt', () => {
    expect(paneShowsPermission('', 'claude')).toBe(false)
    expect(paneShowsPermission(undefined as unknown as string, 'claude')).toBe(false)
  })
})

describe('both chat paths use it', () => {
  it('server.mjs and the chat service call chatPreflight', async () => {
    const fs = await import('fs')
    const path = await import('path')
    const root = path.join(__dirname, '..')
    expect(fs.readFileSync(path.join(root, 'server.mjs'), 'utf8')).toContain('chatPreflight({')
    expect(fs.readFileSync(path.join(root, 'services', 'agents-chat-service.ts'), 'utf8')).toContain('chatPreflight({')
  })
})
