/**
 * agent.needs_you.started and .ended (docs/design/webhook-events.md): an agent waits for a person, or a rule holds
 * something for approval. The agents come from the one status source, so an event never disagrees with the dashboard.
 *
 * Runs after a status change (server.mjs `_statusChanged`) and once a minute. Without a webhook for these events it
 * reads one small file and stops.
 */
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { writeFileAtomicSync } from '@/lib/atomic-write.mjs'
import { presenceFromActivity } from '@/lib/agent-presence'
import { getAgent } from '@/lib/agent-registry'
import { getSelfHostId } from '@/lib/hosts-config'
import { readQuarantine } from '@/lib/policy-approvals'
import { emitNeedsYou, loadWebhooks } from '@/lib/webhook-service'
import { listAgents } from '@/services/agents-core-service'
import { getActivity } from '@/services/sessions-service'
import type { WebhookNeedsYouPayload } from '@/types/agent'

type Open = Pick<WebhookNeedsYouPayload, 'agent' | 'need'>

const SETTLE_MS = 2000 // status updates come in bursts
/** After a start, agents on other machines have not reported yet: their needs are not over */
const START_GRACE_S = 120

const file = () => path.join(os.homedir(), '.aimaestro', 'webhook-needs.json')

function readOpen(): Record<string, Open> {
  try {
    const open = JSON.parse(fs.readFileSync(file(), 'utf8'))
    return open && typeof open === 'object' && !Array.isArray(open) ? open : {}
  } catch { return {} }
}

/** The agents that wait, or null when the list cannot be read */
async function waitingAgents(): Promise<Map<string, Open> | null> {
  const [listed, activity] = await Promise.all([listAgents(), getActivity({ localOnly: true })])
  if (!listed.data || !('agents' in listed.data)) return null
  const hostId = getSelfHostId()
  const out = new Map<string, Open>()
  for (const agent of listed.data.agents) {
    if (presenceFromActivity(activity, { ...agent, hostId: undefined }) !== 'needs-you') continue
    out.set(`agent:${agent.id}`, { agent: { id: agent.id, name: agent.label || agent.name, hostId }, need: { id: '', kind: 'agent' } })
  }
  return out
}

/** What waits for approval, and how the rest ended; null when the store cannot be read */
function approvals(now: number): { pending: Map<string, Open>; ended: Map<string, 'approved' | 'rejected' | 'expired'> } | null {
  try {
    const pending = new Map<string, Open>(), ended = new Map<string, 'approved' | 'rejected' | 'expired'>()
    for (const e of readQuarantine().entries) {
      // Overdue is expired, whether or not the sweep has marked it; this only reads
      const status = e.status === 'pending' && Date.parse(e.expires_at) <= now ? 'expired' : e.status
      if (status !== 'pending') { ended.set(`approval:${e.quarantine_id}`, status); continue }
      if (!e.approvers.some(a => a.ref.startsWith('person:'))) continue // only agents can answer it
      const agent = e.fromParty.kind === 'agent' && e.fromParty.id ? getAgent(e.fromParty.id) : null
      pending.set(`approval:${e.quarantine_id}`, {
        ...(agent && { agent: { id: agent.id, name: agent.label || agent.name, hostId: getSelfHostId() } }),
        need: { id: e.quarantine_id, kind: 'approval' },
      })
    }
    return { pending, ended }
  } catch { return null }
}

/** Compares what waits with what is open, and sends the difference */
export async function checkNeeds(now = Date.now(), uptime = process.uptime()): Promise<void> {
  const wanted = loadWebhooks().some(w => w.events.some(e => e.startsWith('agent.needs_you.')))
  const open = readOpen()
  if (!wanted) {
    if (Object.keys(open).length) fs.rmSync(file(), { force: true })
    return
  }
  const agents = await waitingAgents()
  const held = approvals(now)
  const waiting = new Map([...(agents ?? []), ...(held?.pending ?? [])])
  const events: Array<['started' | 'ended', Open]> = []

  for (const [key, o] of Object.entries(open)) {
    if (waiting.has(key)) continue
    if (key.startsWith('agent:')) {
      if (!agents || uptime < START_GRACE_S) continue
      events.push(['ended', o])
    } else {
      if (!held) continue
      events.push(['ended', { ...o, need: { ...o.need, result: held.ended.get(key) ?? 'expired' } }])
    }
    delete open[key]
  }
  for (const [key, o] of waiting) {
    if (key in open) continue
    open[key] = o.need.id ? o : { ...o, need: { ...o.need, id: `need_${crypto.randomUUID()}` } }
    events.push(['started', open[key]])
  }
  if (!events.length) return
  // First on disk: a crash here loses a notice, the other way round a restart would send it twice
  writeFileAtomicSync(file(), JSON.stringify(open), { mode: 0o600 })
  for (const [what, o] of events) emitNeedsYou(what, o)
}

let settle: ReturnType<typeof setTimeout> | null = null
let running = false

/** A status or an approval changed: look once the burst settles */
export function needsChanged(): void {
  if (settle) return
  settle = setTimeout(() => {
    settle = null
    if (running) return needsChanged()
    running = true
    checkNeeds().catch(e => console.warn('[Webhooks] needs:', (e as Error).message)).finally(() => { running = false })
  }, SETTLE_MS)
  settle.unref?.()
}
