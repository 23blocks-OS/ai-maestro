import { describe, it, expect } from 'vitest'
import { dedupeCards } from '@/lib/task-client'

const card = (id: string, extra: Record<string, unknown> = {}) => ({ id, subject: `Card ${id}`, status: 'pending', ...extra })

describe('the same card from two hosts is listed once', () => {
  const shared = [
    { ...card('c-mini'), hostBase: 'http://mini' }, { ...card('c-both'), hostBase: 'http://mini' },
    { ...card('c-lola'), hostBase: 'http://lola' }, { ...card('c-both', { subject: 'Card c-both (lola copy)' }), hostBase: 'http://lola' },
  ]
  it('dedupeCards keeps the first copy: the board\'s own, then project cards, then the shared ones in host order', () => {
    const own = [card('c-both', { subject: 'Card c-both (own board)' })]
    const merged = dedupeCards([...own, ...shared])
    expect(merged.filter(c => c.id === 'c-both')).toHaveLength(1)
    expect(merged.find(c => c.id === 'c-both')!.subject).toBe('Card c-both (own board)')
    expect(merged.map(c => c.id).sort()).toEqual(['c-both', 'c-lola', 'c-mini'])
  })

  it('two shared answers with the same id: the first host listed wins', () => {
    const merged = dedupeCards(shared) as Array<{ id: string; hostBase: string }>
    expect(merged.find(c => c.id === 'c-both')!.hostBase).toBe('http://mini')
  })
})

describe('GET /api/tasks/shared', () => {
  it('is never prerendered, and is served by the headless router too', async () => {
    const fs = await import('fs')
    const path = await import('path')
    const route = fs.readFileSync(path.join(__dirname, '../app/api/tasks/shared/route.ts'), 'utf8')
    expect(route).toMatch(/export const dynamic = 'force-dynamic'/)
    const headless = fs.readFileSync(path.join(__dirname, '../services/headless-router.ts'), 'utf8')
    expect(headless).toContain('getSharedTasks')
    expect(headless).toContain('/^\\/api\\/tasks\\/shared$/')
  })

  it('answers 400 without an agent and with the cards for one', async () => {
    vi.resetModules()
    vi.doMock('@/services/agent-tasks-service', () => ({
      getSharedTasks: (agent: string, names: string[]) => (agent ? { data: { cards: [{ id: 'c1', asked: agent, names }] }, status: 200 } : { error: 'missing_field', message: 'agent is required', status: 400 }),
    }))
    const { GET } = await import('@/app/api/tasks/shared/route')
    const bad = await GET(new Request('http://x/api/tasks/shared') as never)
    expect(bad.status).toBe(400)
    const good = await GET(new Request('http://x/api/tasks/shared?agent=a2&as=beta,%20Ana,') as never)
    expect(good.status).toBe(200)
    expect(await good.json()).toEqual({ cards: [{ id: 'c1', asked: 'a2', names: ['beta', 'Ana'] }] })
    vi.doUnmock('@/services/agent-tasks-service')
  })
})
