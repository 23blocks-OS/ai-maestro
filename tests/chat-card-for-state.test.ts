/**
 * The chat card for a hook state is built one way for the live push and for the history a reconnecting
 * chat gets. Before, the history served Claude Code's option-less report as it was, so a chat that came
 * back from the terminal tab during a pending question showed its text with no buttons.
 */
import { describe, it, expect, vi } from 'vitest'
import { parsePermissionMenu } from '@/lib/pane-permission.mjs'
import { chatCardForState } from '@/lib/pane-approval.mjs'
import { observedPermissionVerdict } from '@/lib/observed-permission.mjs'

// Claude Code 2.1.346, tmux capture-pane of a real dialog (111 columns), 2026-12-12
const DIALOG_2_1_346 = [
  '───────────────────────────────────────────────────────────────────────────────────────────────────────────────',
  ' Bash command',
  ' Write "bye" into bye.txt in the working directory',
  '╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
  ' echo bye > bye.txt',
  '╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
  ' │ Claude requested permissions to edit /work/proj/bye.txt which',
  ' │ is a sensitive file.',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  '   2. Yes, and always allow access to /work/proj from this',
  '      project',
  '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
  '   4. No',
  ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel',
  '────────────────────────────────────────────────────────────────────────────────────────────────── Next steps ─',
].join('\n')

const UPDATED = '2026-12-12T18:49:17.000Z'
const observed = {
  status: 'permission_request', observed: true, options: [], toolName: 'Bash',
  toolInput: { command: 'echo bye > bye.txt' }, description: 'Run: echo bye > bye.txt',
  message: 'Claude wants to bash', updatedAt: UPDATED,
}

describe('chatCardForState', () => {
  it('reads the 2.1.346 dialog, and the sweep keeps it', () => {
    expect(parsePermissionMenu(DIALOG_2_1_346)?.options.map((o: any) => o.key)).toEqual(['1', '2', '3', '4'])
    expect(observedPermissionVerdict({ ageMs: 9000, paneText: DIALOG_2_1_346 })).toBe('keep')
  })

  it('gives an option-less observed report its buttons from the pane (the reconnect case)', () => {
    const card = chatCardForState(observed, { readPane: () => parsePermissionMenu(DIALOG_2_1_346) })
    expect(card.options.map((o: any) => o.key)).toEqual(['1', '2', '3', '4'])
    expect(card.status).toBe('permission_request')
  })

  it('is no card once the sweep found this very request over', () => {
    const readPane = vi.fn()
    expect(chatCardForState(observed, { expiredAt: Date.parse(UPDATED), readPane })).toBeNull()
    expect(readPane).not.toHaveBeenCalled()
  })

  it('an expiry of an older request does not hide a newer one', () => {
    const card = chatCardForState(observed, { expiredAt: Date.parse(UPDATED) - 60_000, readPane: () => parsePermissionMenu(DIALOG_2_1_346) })
    expect(card.options).toHaveLength(4)
  })

  it('keeps the report when the pane shows no menu, and leaves a card with options alone', () => {
    expect(chatCardForState(observed, { readPane: () => null })).toBe(observed)
    const withOptions = { ...observed, observed: false, options: [{ key: '1', label: 'Yes' }] }
    const readPane = vi.fn()
    expect(chatCardForState(withOptions, { readPane })).toBe(withOptions)
    expect(readPane).not.toHaveBeenCalled()
  })
})
