/**
 * Messages the B061 rules would refuse (docs/design/agent-address-rules.md, rollout step 1). Nothing is refused
 * yet: each one is written down, so we can see who sends to a short or shared name before the rules change.
 * One JSON line each in ~/.aimaestro/logs/address-warnings.jsonl, read by the Doctor's address-rules check.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'

export type AddressWarningKind =
  | 'partial-name' // found by the last part of a name ("crm" -> "api-crm"): AMP has no such rule
  | 'shared-name' // agents on more than one computer have this name: which one gets it is a guess
  | 'pending-hides' // a pending agent here stopped a message, and an agent elsewhere has the name

export interface AddressWarning {
  at: string
  kind: AddressWarningKind
  /** The name or address as it was given */
  given: string
  /** The agents it matched, as name@host */
  matched: string[]
  /** Which lookup found it */
  where: string
  from?: string
}

const MAX_BYTES = 1024 * 1024
const KEEP_BYTES = 512 * 1024
/** The same warning from the same place is written once a minute, not on every retry */
const QUIET_MS = 60_000
const lastWritten = new Map<string, number>()

export function addressWarningsFile(home = os.homedir()): string {
  return path.join(home, '.aimaestro', 'logs', 'address-warnings.jsonl')
}

/** Never throws, and never changes the delivery. Under vitest it writes only to a file the test names. */
export function recordAddressWarning(w: Omit<AddressWarning, 'at'>, fileArg?: string, now = Date.now()): void {
  const file = fileArg ?? (process.env.VITEST ? null : addressWarningsFile())
  if (!file) return
  const clip = (s: string) => s.slice(0, 300)
  const key = `${file}|${w.kind}|${clip(w.given)}|${w.where}|${clip(w.from ?? '')}`
  if (now - (lastWritten.get(key) ?? -Infinity) < QUIET_MS) return
  if (lastWritten.size > 1000) for (const [k, t] of lastWritten) if (now - t >= QUIET_MS) lastWritten.delete(k)
  lastWritten.set(key, now)
  try {
    const line: AddressWarning = {
      at: new Date(now).toISOString(), kind: w.kind, given: clip(w.given), matched: w.matched.slice(0, 10).map(clip), where: w.where,
      ...(w.from && { from: clip(w.from) }),
    }
    console.warn(`[AddressRules] ${line.kind}: "${line.given}" -> ${line.matched.join(', ') || 'nobody'} (${line.where}${line.from ? `, from ${line.from}` : ''})`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, JSON.stringify(line) + '\n')
    if (fs.statSync(file).size > MAX_BYTES) {
      // The newest half megabyte, from a line start
      const text = fs.readFileSync(file, 'utf8')
      const tail = text.slice(-KEEP_BYTES)
      fs.writeFileSync(file, tail.slice(tail.indexOf('\n') + 1))
    }
  } catch (error) {
    console.warn('[AddressRules] Could not record a warning:', (error as Error).message)
  }
}

/** Warnings at or after `sinceMs`, oldest first; unreadable lines are skipped */
export function readAddressWarnings(sinceMs: number, file = addressWarningsFile()): AddressWarning[] {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { return [] }
  const out: AddressWarning[] = []
  for (const l of text.split('\n')) {
    if (!l) continue
    try {
      const w = JSON.parse(l) as AddressWarning
      if (Date.parse(w.at) >= sinceMs) out.push(w)
    } catch { /* a torn line */ }
  }
  return out
}
