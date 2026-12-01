'use client'

import { useState, useEffect, useCallback, useMemo } from 'react'
import { onlineHostsByPerson, type MeshPerson, type MeshDevice } from '@/lib/people-fanout'
import { fetchFeedFromHosts } from '@/lib/mesh-fetch'
import type { PersonRecord } from '@/types/person'
import type { PersonDeviceRecord } from '@/types/person-device'
import type { Host } from '@/types/host'

export type { MeshPerson, MeshDevice }

/** The people of every host, from this page's own host (the mesh feeds). A host that is down is named, never silently empty. */
export function usePeople(hosts: Host[], includeInactive = false) {
  const [people, setPeople] = useState<MeshPerson[]>([])
  const [unreachable, setUnreachable] = useState<string[]>([])
  const [online, setOnline] = useState<Map<string, string[]>>(new Map())
  const [devices, setDevices] = useState<MeshDevice[]>([])
  const [loading, setLoading] = useState(true)
  const key = hosts.map(h => `${h.id}|${h.url}|${h.enabled}`).join(',') + `|${includeInactive}`

  const load = useCallback(async () => {
    const [p, d] = await Promise.all([
      // A host with no such feed yet (not updated) simply holds no people
      fetchFeedFromHosts<{ people?: PersonRecord[] }>(hosts, 'peopleList', '/api/people', 8000, { missingIsEmpty: true }),
      fetchFeedFromHosts<{ devices?: PersonDeviceRecord[] }>(hosts, 'personDevices', '/api/people-devices', 8000, { missingIsEmpty: true }),
    ])
    const name = (h: Host) => h.name || h.id
    // The same id on two hosts (a person added on both) is shown once per host record, labelled by host
    setPeople(p.flatMap(a => (a.data?.people || [])
      .filter(x => includeInactive || x.active)
      .map(x => ({ ...x, hostBase: a.base, hostName: name(a.host) })))
      .sort((a, b) => a.displayName.localeCompare(b.displayName)))
    const devs: MeshDevice[] = d.flatMap(a => (a.data?.devices || []).map(x => ({ ...x, hostName: name(a.host), hostBase: a.base })))
    setOnline(onlineHostsByPerson(devs))
    setDevices(devs)
    setUnreachable(p.filter(a => !a.ok).map(a => name(a.host)))
    setLoading(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  useEffect(() => {
    load()
    const timer = setInterval(load, 15_000)
    return () => clearInterval(timer)
  }, [load])

  /** online: personId -> the hosts where their app was seen in the last 90 s; devices: every paired device, with its signing key */
  return useMemo(() => ({ people, online, devices, unreachable, loading, refresh: load }), [people, online, devices, unreachable, loading, load])
}
