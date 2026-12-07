/** The sidebar's unread-count poll must not restart on every status update: each restart sent one request per agent. */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'

describe('sidebar unread-count poll', () => {
  const src = fs.readFileSync('components/AgentList.tsx', 'utf-8')
  const effect = src.slice(src.indexOf('const fetchUnreadCounts'), src.indexOf('// Persist view mode'))
  it('keys on agent ids and hosts, not the agents array', () => {
    expect(effect).toMatch(/\}, \[unreadKey\]\)/)
    expect(effect).not.toMatch(/\}, \[agents\]\)/)
  })
  it('skips a round while the last one is still running', () => {
    expect(effect).toContain('if (running) return')
  })
})
