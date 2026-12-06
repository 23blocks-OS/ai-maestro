/**
 * Widget push: when the number of agents that need a person changes (counts.needsYou of /api/agents/signals),
 * tell every phone with a widget push to refresh its widgets. The push carries nothing: the widget fetches
 * /api/agents/signals itself. Apple budgets these pushes per day, so only a needsYou change sends one, and
 * a phone gets at most one per FLOOR_MS, plus one trailing push after the floor so it always ends on the
 * current number.
 *
 * Driven by status changes (statusChanged, called from the status broadcast), never by a timer.
 */
import { loadDevices, getDevice, clearWidgetPush } from '@/lib/person-devices-registry'
import { getAgentSignals } from '@/services/agent-signals-service'

export const FLOOR_MS = 60_000
const SETTLE_MS = 1000 // status updates come in bursts: count once they settle
const TIMEOUT_MS = 8000

let lastCount: number | null = null
let settle: ReturnType<typeof setTimeout> | null = null
const sentAt = new Map<string, number>()
const trailing = new Map<string, ReturnType<typeof setTimeout>>()

/** A status moved somewhere in the mesh: count again once the burst settles */
export function statusChanged(): void {
  if (settle) return
  settle = setTimeout(() => { settle = null; void checkWidgets().catch(e => console.warn('[WidgetPush]', (e as Error).message)) }, SETTLE_MS)
  settle.unref?.()
}

/** Push to every phone with a widget push when needsYou changed since the last count */
export async function checkWidgets(now = Date.now()): Promise<void> {
  const devices = loadDevices().filter(d => d.widgetPush)
  if (!devices.length) return
  const res = await getAgentSignals(now)
  const count = res.data && 'counts' in res.data ? res.data.counts.needsYou : undefined
  if (typeof count !== 'number') return
  const changed = lastCount !== null && count !== lastCount
  lastCount = count
  if (!changed) return
  for (const d of devices) schedule(d.deviceId, now)
}

function schedule(deviceId: string, now: number): void {
  const wait = (sentAt.get(deviceId) ?? -Infinity) + FLOOR_MS - now
  if (wait <= 0) { void send(deviceId, now); return }
  if (trailing.has(deviceId)) return // one trailing push covers every change inside the floor
  const t = setTimeout(() => { trailing.delete(deviceId); void send(deviceId, Date.now()) }, wait)
  t.unref?.()
  trailing.set(deviceId, t)
}

/** POST the sealed token to the relay; 410 means the phone's widget token is dead. The token is never logged. */
async function send(deviceId: string, now: number): Promise<void> {
  const w = getDevice(deviceId)?.widgetPush
  if (!w) return
  sentAt.set(deviceId, now)
  let status: number | null = null
  try {
    const res = await fetch(w.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: w.token }), signal: AbortSignal.timeout(TIMEOUT_MS) })
    status = res.status
  } catch { /* relay unreachable: the next change tries again */ }
  console.log(`[WidgetPush] ${deviceId}: relay answered ${status ?? 'nothing'}`)
  if (status === 410) clearWidgetPush(deviceId, w.token)
}

/** Tests only */
export function resetWidgetPush(): void {
  lastCount = null
  if (settle) clearTimeout(settle)
  settle = null
  sentAt.clear()
  for (const t of trailing.values()) clearTimeout(t)
  trailing.clear()
}
