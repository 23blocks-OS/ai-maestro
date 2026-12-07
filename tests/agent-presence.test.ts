/**
 * One rule for what an agent is doing, shared by every view
 * (lib/agent-presence.ts): green working, orange needs you, yellow ready,
 * grey offline. Before, green meant "working" in the sidebar and "ready" in
 * the chat, and a minute of idleness showed as "waiting".
 */

import { describe, it, expect } from 'vitest'
import { presenceFrom, hookNeedsYou, PRESENCE_STYLE, normalizeActivityStatus } from '@/lib/agent-presence'
import { avatarStateForPresence, avatarStateFrom } from '@/components/LiveAvatar'

describe('hookNeedsYou', () => {
  it('is a real block: an approval or an open question', () => {
    expect(hookNeedsYou('permission_request')).toBe(true)
    expect(hookNeedsYou('waiting_for_input', 'permission_prompt')).toBe(true)
    expect(hookNeedsYou('waiting_for_input', 'elicitation_dialog')).toBe(true)
  })
  it('is not "still idle after a minute" (Claude Code idle_prompt) nor a finished turn', () => {
    expect(hookNeedsYou('waiting_for_input', 'idle_prompt')).toBe(false)
    expect(hookNeedsYou('idle')).toBe(false)
    expect(hookNeedsYou('active')).toBe(false)
  })
})

describe('presenceFrom', () => {
  it('maps each situation to one presence', () => {
    expect(presenceFrom({ online: false })).toBe('offline')
    expect(presenceFrom({ online: true, activity: 'active' })).toBe('working')
    expect(presenceFrom({ online: true, hookStatus: 'working' })).toBe('working')
    expect(presenceFrom({ online: true, hookStatus: 'permission_request' })).toBe('needs-you')
    expect(presenceFrom({ online: true, activity: 'waiting' })).toBe('needs-you')
    expect(presenceFrom({ online: true, activity: 'idle' })).toBe('ready')
    expect(presenceFrom({ online: true, activity: 'waiting', hookStatus: 'waiting_for_input', notificationType: 'idle_prompt' })).toBe('ready')
  })

  it('uses distinct colours: green, orange, yellow, grey', () => {
    expect(PRESENCE_STYLE.working.dot).toContain('emerald')
    expect(PRESENCE_STYLE['needs-you'].dot).toContain('orange')
    expect(PRESENCE_STYLE.ready.dot).toContain('yellow')
    expect(PRESENCE_STYLE.offline.dot).toContain('gray')
    expect(PRESENCE_STYLE.ready.dot).not.toContain('animate-pulse') // ready is steady
  })
})

describe('the avatar follows the same presence', () => {
  it('plays the matching loop', () => {
    expect(avatarStateForPresence('working')).toBe('working')
    expect(avatarStateForPresence('needs-you')).toBe('waiting')
    expect(avatarStateForPresence('ready')).toBe('idle')
    expect(avatarStateForPresence('offline')).toBe('sleeping')
    expect(avatarStateFrom({ online: true, activity: 'waiting', hookStatus: 'waiting_for_input', notificationType: 'idle_prompt' })).toBe('idle')
  })
})

describe('normalizeActivityStatus (every broadcast goes through it)', () => {
  it('turns raw hook words into the sidebar vocabulary', () => {
    expect(normalizeActivityStatus('waiting_for_input', 'permission_prompt')).toBe('waiting')
    expect(normalizeActivityStatus('waiting_for_input', 'idle_prompt')).toBe('idle')
    expect(normalizeActivityStatus('permission_request')).toBe('waiting')
    expect(normalizeActivityStatus('active')).toBe('active')
    expect(normalizeActivityStatus('working')).toBe('active')
    expect(normalizeActivityStatus('idle')).toBe('idle')
    expect(normalizeActivityStatus('waiting')).toBe('waiting')
  })

  it('reads a raw word that reached the sidebar anyway (older server) correctly', () => {
    // The Titania case: header said "Needs you", sidebar said "Ready"
    expect(presenceFrom({ online: true, activity: 'waiting_for_input', notificationType: 'permission_prompt' })).toBe('needs-you')
    expect(presenceFrom({ online: true, activity: 'permission_request' })).toBe('needs-you')
    expect(presenceFrom({ online: true, activity: 'waiting_for_input', notificationType: 'idle_prompt' })).toBe('ready')
  })
})

describe('same name on two hosts', () => {
  it('reads name@host first, so a local agent with the same name cannot hide the remote one', async () => {
    const { presenceFromActivity } = await import('@/hooks/useSessionActivity')
    const activity: any = { 'piano-instructor': { status: 'idle' }, 'piano-instructor@mini-lola': { status: 'active', hookStatus: 'working' } }
    const online = { status: 'online' }
    expect(presenceFromActivity(activity, { name: 'piano-instructor', hostId: 'mini-lola', session: online })).toBe('working')
    expect(presenceFromActivity(activity, { name: 'piano-instructor', hostId: 'self', session: online })).toBe('ready')
  })
})

describe('presenceFromActivity: the one mapping every view uses', () => {
  it('reads an agent by session name, then by id, with the full hook detail', async () => {
    const { presenceFromActivity } = await import('@/hooks/useSessionActivity')
    const activity: any = {
      'api-jarvis': { status: 'active', lastActivity: '' },
      'b-id': { status: 'waiting', hookStatus: 'waiting_for_input', notificationType: 'permission_prompt', lastActivity: '' },
    }
    const online = { status: 'online' }
    expect(presenceFromActivity(activity, { name: 'api-jarvis', id: 'a-id', session: online })).toBe('working')
    expect(presenceFromActivity(activity, { name: 'other', id: 'b-id', session: online })).toBe('needs-you')
    expect(presenceFromActivity(activity, { name: 'nobody', id: 'x', session: online })).toBe('ready')
    expect(presenceFromActivity(activity, { name: 'api-jarvis', id: 'a-id', session: { status: 'offline' } })).toBe('offline')
    // A bare { name, id } is an open terminal or chat: what runs there is live
    expect(presenceFromActivity(activity, { name: 'api-jarvis' })).toBe('working')
    // The server's verdict wins over a stale session status
    expect(presenceFromActivity(activity, { name: 'api-jarvis', lifecycle: 'running', session: { status: 'offline' } })).toBe('working')
    expect(presenceFromActivity(activity, { name: 'api-jarvis', lifecycle: 'hibernated', session: online })).toBe('offline')
  })

  it('isRunning and isHibernated read the lifecycle, else an older host\'s session status', async () => {
    const { isRunning, isHibernated, statusRank } = await import('@/lib/agent-presence')
    expect(isRunning({ lifecycle: 'running' })).toBe(true)
    expect(isRunning({ lifecycle: 'stopped-outside', sessions: [{ status: 'online' }] })).toBe(false)
    expect(isHibernated({ lifecycle: 'stopped-outside', sessions: [{ status: 'offline' }] })).toBe(false)
    expect(isHibernated({ lifecycle: 'hibernated' })).toBe(true)
    // An older host: no lifecycle field
    expect(isRunning({ sessions: [{ status: 'offline' }, { status: 'online' }] })).toBe(true)
    expect(isHibernated({ session: { status: 'offline' }, sessions: [{ status: 'offline' }] })).toBe(true)
    expect(statusRank({ lifecycle: 'running' })).toBe(2)
    expect(statusRank({ lifecycle: 'hibernated' })).toBe(1)
    expect(statusRank({ lifecycle: 'never-run' })).toBe(0)
  })
})

describe('an agent whose host cannot be reached', () => {
  it('is Unknown, whatever its last list or status said', async () => {
    const { presenceFromActivity } = await import('@/hooks/useSessionActivity')
    const activity: any = { dahlia: { status: 'active', lastActivity: '' } }
    expect(presenceFromActivity(activity, { name: 'dahlia', session: { status: 'online' } })).toBe('working')
    expect(presenceFromActivity(activity, { name: 'dahlia', session: { status: 'online' }, hostUnreachable: true })).toBe('unknown')
  })
})

describe('a blocked agent: Needs you, with the reason from the same feed', () => {
  it('reads waiting with no hook status as Needs you, and gives the reason; none for an unreachable host', async () => {
    const { presenceFromActivity, blockedFromActivity } = await import('@/hooks/useSessionActivity')
    const activity: any = {
      'acme-new': { status: 'waiting', blocked: 'startup blocked: Select login method:', lastActivity: '' },
      'acme-ops': { status: 'idle', lastActivity: '' },
    }
    const online = { status: 'online' }
    expect(presenceFromActivity(activity, { name: 'acme-new', session: online })).toBe('needs-you')
    expect(blockedFromActivity(activity, { name: 'acme-new' })).toBe('startup blocked: Select login method:')
    expect(blockedFromActivity(activity, { name: 'acme-ops' })).toBeUndefined()
    expect(blockedFromActivity(activity, { name: 'acme-new', hostUnreachable: true })).toBeUndefined()
  })
})
