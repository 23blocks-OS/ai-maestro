/**
 * Holds on an agent's new work. An optional part of this installation (one that puts agents in meetings) registers
 * here at startup; without one nothing is ever held. Kept on globalThis because server.mjs and Next load their own
 * copies of this module in one process.
 */
import type { WakeContext } from '@/lib/wake-chain'

export interface AgentHolds {
  /** The meeting the agent is in on this host, or null */
  meetingOf(agentId: string): string | null
  /** True when the wake is kept for later (the part gives it back itself) */
  holdWake(ctx: WakeContext): boolean
}

const g = globalThis as unknown as { _agentHolds?: AgentHolds }

export function registerAgentHolds(holds: AgentHolds | undefined): void {
  g._agentHolds = holds
}

export const meetingOf = (agentId: string): string | null => g._agentHolds?.meetingOf(agentId) ?? null

export const holdWake = (ctx: WakeContext): boolean => g._agentHolds?.holdWake(ctx) ?? false
