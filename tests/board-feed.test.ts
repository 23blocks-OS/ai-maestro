import { describe, it, expect } from 'vitest'
import { assignedTo, coOwnedBy, type BoardFeed } from '@/lib/board-feed'

const c = (id: string, extra: Record<string, unknown> = {}) => ({ id, subject: id, status: 'pending', ...extra }) as any

const feed: BoardFeed = {
  projectCards: [c('p1', { assigneeAgentId: 'a1' }), c('p2', { assigneeAgentId: 'a2' })],
  coOwned: [
    c('own-board', { scope: 'agent', ownerAgentId: 'a1', primary: 'a1', owners: ['a1'] }),
    c('assigned', { scope: 'team', primary: 'a1', owners: ['a1'] }),
    c('by-name', { scope: 'team', primary: 'a2', owners: ['Ada'] }),
    c('by-id', { scope: 'project', primary: null, owners: ['A1'] }),
    c('other', { scope: 'team', primary: 'a2', owners: ['a3'] }),
  ],
}

describe('board cards from the mesh feed (the rules of /api/projects?assignee= and /api/tasks/shared)', () => {
  it('project cards: only the ones assigned to the agent', () => {
    expect(assignedTo(feed, 'a1').map(x => x.id)).toEqual(['p1'])
    expect(assignedTo(null, 'a1')).toEqual([])
  })

  it('shared cards: co-owned by id (any case) or by a name, never its own board or its own assignment', () => {
    expect(coOwnedBy(feed, 'a1', ['ada']).map(x => x.id)).toEqual(['by-name', 'by-id'])
    expect(coOwnedBy(feed, 'a1').map(x => x.id)).toEqual(['by-id'])
    expect(coOwnedBy(undefined, 'a1')).toEqual([])
  })
})
