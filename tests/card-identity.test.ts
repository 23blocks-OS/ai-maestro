/**
 * An answer tapped on an old card is not pressed into the next question (a second device, a late tap).
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { cardIdentity, cardStillCurrent } from '@/lib/chat-verify.mjs'
import { parseCodexApproval, parseCopilotApproval } from '@/lib/pane-approval.mjs'

const card = (cmd: string) => ({ status: 'permission_request', screen: { command: cmd }, options: [{ key: '1', label: 'Yes' }, { key: '2', label: 'No' }] })
const hook = (at: string) => ({ status: 'permission_request', observed: true, updatedAt: at, toolName: 'Bash' })

describe('cardIdentity', () => {
  it('is the menu when there is one, else the hook request', () => {
    expect(cardIdentity(hook('T1'), card('ls'))).toMatch(/^p:/)
    expect(cardIdentity(hook('T1'), { status: 'permission_request' })).toBe('h:T1')
    expect(cardIdentity({ status: 'permission_request', updatedAt: 'T1' }, null)).toBeNull() // not Claude's observed request
    expect(cardIdentity(null, card('ls'))).toBe(cardIdentity(null, card('ls')))
    expect(cardIdentity(null, card('ls'))).not.toBe(cardIdentity(null, card('rm x')))
  })
  it('does not change with how the pane wrapped the text', () => {
    expect(cardIdentity(null, card('npm  run\n test'))).toBe(cardIdentity(null, card('npm run test')))
  })
  it('tells two Copilot prompts with the same buttons apart', () => {
    const read = (f: string) => parseCopilotApproval(fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/approval', f), 'utf8'))
    expect(cardIdentity(null, read('copilot-create-file.txt'))).not.toBe(cardIdentity(null, read('copilot-edit-file.txt')))
  })
  it('reads the same from a real Codex pane twice', () => {
    const pane = fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/approval/codex-approval.txt'), 'utf8')
    expect(cardIdentity(null, parseCodexApproval(pane))).toMatch(/^p:/)
    expect(cardIdentity(null, parseCodexApproval(pane))).toBe(cardIdentity(null, parseCodexApproval(pane)))
  })
})

describe('cardStillCurrent', () => {
  it('refuses a card for an earlier question', () => {
    const old = cardIdentity(hook('T1'), card('ls'))
    expect(cardStillCurrent(old, hook('T2'), card('rm -rf build'))).toBe(false)
    expect(cardStillCurrent('h:T1', hook('T2'), null)).toBe(false)
  })
  it('takes the card of the question on screen, whichever way it was named', () => {
    const id = cardIdentity(hook('T1'), card('ls'))
    expect(cardStillCurrent(id, hook('T1'), card('ls'))).toBe(true)
    expect(cardStillCurrent(id, { status: 'waiting_for_input', updatedAt: 'T9' }, card('ls'))).toBe(true) // the hook moved on, the menu did not
    expect(cardStillCurrent('h:T1', hook('T1'), card('ls'))).toBe(true) // an option-less card, the menu read later
  })
  it('leaves an old client and an unreadable screen to the screen check', () => {
    expect(cardStillCurrent(undefined, hook('T2'), card('x'))).toBe(true)
    expect(cardStillCurrent('h:T1', null, null)).toBe(true)
  })
})
