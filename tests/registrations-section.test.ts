import { describe, it, expect, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { RegistrationsView, decideRegistration, type RegistrationsState } from '@/components/settings/RegistrationsSection'

const FP = 'SHA256:abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG='
const rows = [
  { id: 'id-1', name: 'acme-bot', address: 'acme-bot@acme.aimaestro.local', kind: 'agent' as const, fingerprint: FP, registeredAt: '2026-12-14T10:00:00Z' },
  { id: 'id-2', name: 'acme-gw', label: 'Acme Gateway', kind: 'assistant' as const, platform: 'slack' },
]
const base: RegistrationsState = { approvalRequired: true, pending: rows, confirming: null, error: null }
const noop = () => {}
const render = (state: RegistrationsState, loading = false) =>
  renderToStaticMarkup(createElement(RegistrationsView, { state, loading, busy: null, onRefresh: noop, onToggle: noop, onDecide: noop, onCancel: noop, onDismiss: noop }))
const ok = (body: unknown) => vi.fn(async () => ({ ok: true, status: 200, json: async () => body })) as any

describe('the list', () => {
  const html = render(base)

  it('shows each pending row: name, address, kind, short fingerprint, and Approve / Reject', () => {
    expect(html).toContain('acme-bot')
    expect(html).toContain('acme-bot@acme.aimaestro.local')
    expect(html).toContain('Acme Gateway')
    expect(html).toMatch(/>gateway<\/span>/)
    expect(html).toMatch(/>agent<\/span>/)
    expect(html).toContain('SHA256:abcdefghijklm…')
    expect(html.match(/>Approve<\/button>/g)).toHaveLength(2)
    expect(html.match(/>Reject<\/button>/g)).toHaveLength(2)
    expect(html).not.toContain('Yes, reject')
  })

  it('shows the approval setting as a checkbox, checked when required', () => {
    expect(html).toMatch(/<input type="checkbox" checked=""/)
    expect(render({ ...base, approvalRequired: false })).not.toMatch(/checked=""/)
  })

  it('shows the inline confirm only on the row being rejected', () => {
    const confirming = render({ ...base, confirming: 'id-1' })
    expect(confirming).toContain('Reject acme-bot? Its key is revoked')
    expect(confirming.match(/>Yes, reject<\/button>/g)).toHaveLength(1)
    expect(confirming.match(/>Approve<\/button>/g)).toHaveLength(1)
  })

  it('shows an empty state, and the API message on error', () => {
    const empty = render({ ...base, pending: [] })
    expect(empty).toContain('No registration waits for approval')
    expect(empty).not.toContain('>Approve<')
    expect(render({ ...base, error: "Pending registration 'id-9' not found" })).toContain('Pending registration &#x27;id-9&#x27; not found')
  })
})

describe('deciding', () => {
  it('Approve posts to the approve route and removes the row', async () => {
    const f = ok({ approved: { id: 'id-1' } })
    const next = await decideRegistration(base, 'id-1', 'approve', f)
    expect(f).toHaveBeenCalledWith('/api/registrations/id-1/approve', { method: 'POST' })
    expect(next.pending.map(p => p.id)).toEqual(['id-2'])
  })

  it('Reject asks first and calls nothing; the second click posts to the reject route', async () => {
    const f = ok({ rejected: 'id-2' })
    const asked = await decideRegistration(base, 'id-2', 'reject', f)
    expect(f).not.toHaveBeenCalled()
    expect(asked.confirming).toBe('id-2')
    expect(asked.pending).toHaveLength(2)
    const done = await decideRegistration(asked, 'id-2', 'reject', f)
    expect(f).toHaveBeenCalledWith('/api/registrations/id-2/reject', { method: 'POST' })
    expect(done.pending.map(p => p.id)).toEqual(['id-1'])
    expect(done.confirming).toBeNull()
  })

  it('a confirm on another row does not count for this one', async () => {
    const f = ok({})
    const next = await decideRegistration({ ...base, confirming: 'id-1' }, 'id-2', 'reject', f)
    expect(f).not.toHaveBeenCalled()
    expect(next.confirming).toBe('id-2')
  })

  it('keeps the row and shows the API message when the server refuses', async () => {
    const f = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ error: 'not_found', message: "Pending registration 'id-1' not found" }) })) as any
    const next = await decideRegistration(base, 'id-1', 'approve', f)
    expect(next.pending).toHaveLength(2)
    expect(next.error).toBe("Pending registration 'id-1' not found")
  })
})
