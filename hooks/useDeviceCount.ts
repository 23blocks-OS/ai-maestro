import { useEffect, useState } from 'react'

/** How many devices an agent owns, while `open`. 0 until known, or when its host has no device controller. */
export function useDeviceCount(open: boolean, baseUrl: string, agentId: string): number {
  const [count, setCount] = useState(0)
  useEffect(() => {
    setCount(0)
    if (!open) return
    let current = true
    fetch(`${baseUrl}/api/agents/${agentId}/devices`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (current && Array.isArray(d?.devices)) setCount(d.devices.length) })
      .catch(() => {})
    return () => { current = false }
  }, [open, baseUrl, agentId])
  return count
}
