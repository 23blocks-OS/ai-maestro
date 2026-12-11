'use client'

import { useState, useEffect } from 'react'
import type { Host } from '@/types/host'
import { fetchFeedFromHosts } from '@/lib/mesh-fetch'

export interface TaskCounts { open: number; waiting: number; waitingOnOperator: number }

/**
 * Open cards per agent across every host: ONE call per host (not one per agent), every 30 s.
 * Each host answers for the cards it holds (an agent's own and team cards, and the project cards it stores);
 * an unreachable host just contributes nothing.
 */
export function useTaskSummary(hosts: Host[]): Record<string, TaskCounts> {
  const [counts, setCounts] = useState<Record<string, TaskCounts>>({})
  const key = hosts.map(h => `${h.id}|${h.url}|${h.enabled}`).join(',')

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      const answers = await fetchFeedFromHosts<{ agents?: Record<string, TaskCounts> }>(hosts, 'taskSummary', '/api/tasks/summary', 5000)
      const results = answers.map(a => (a.data?.agents || {}) as Record<string, TaskCounts>)
      if (cancelled) return
      // A project card is counted by the host that stores the project, for an agent that may live on another host:
      // the same agent can appear in several answers, so add them up instead of letting one overwrite the other
      const total: Record<string, TaskCounts> = {}
      for (const answer of results) {
        for (const [agentId, c] of Object.entries(answer)) {
          const t = (total[agentId] ||= { open: 0, waiting: 0, waitingOnOperator: 0 })
          t.open += c.open; t.waiting += c.waiting
          // a host before 0.107.92 calls it waitingOnJuan
          t.waitingOnOperator += c.waitingOnOperator ?? (c as { waitingOnJuan?: number }).waitingOnJuan ?? 0
        }
      }
      setCounts(total)
    }
    load()
    const timer = setInterval(load, 30_000)
    return () => { cancelled = true; clearInterval(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  return counts
}
