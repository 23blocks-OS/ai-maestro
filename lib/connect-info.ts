/**
 * What a phone needs to find this computer: the addresses, best first, and a link the app reads from a QR code (#798).
 * v 1: no secrets, the network is the security. v 2, on a host with an access token (F058, docs/ACCESS-MODES.md): the
 * link also carries a one-time pairing code, which the app trades for the token at POST /access/pair, and lists only
 * the addresses that can carry the token (tokenSafeUrl: https or Tailscale); the others are in `insecureUrls`, shown
 * to the operator and left out of the link.
 */
import { tokenSafeUrl } from '@/lib/access-token.mjs'

export interface ConnectInfo {
  v: 1 | 2
  hostId: string
  name: string
  organization?: string
  urls: string[]
  /** v 2 only: this host's plain-HTTP LAN addresses, which cannot carry the token (not in `urls` or the link) */
  insecureUrls?: string[]
  link: string
}

interface ConnectInput {
  hostId: string
  name: string
  organization?: string
  port: number
  bindHost: string
  localIPs: { ip: string; interface: string }[]
  tailscaleStatus?: any
  tailscaleServe?: any
  /** HTTPS addresses this host is published at (its hosts.json URL, AIMAESTRO_PUBLIC_URL): a host on the internet */
  publicUrls?: string[]
  /** A one-time pairing code (lib/access-token.mjs): present only when the host has an access token */
  code?: string
}

const isTailscale = (ip: string) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)
// Docker and VM networks live only inside this computer: a phone would wait on each one until it timed out
const isVirtual = (name: string) => /^(bridge|vmnet|vmenet|vnic|vboxnet|virbr|docker|br-|veth|tap|tun|utun)/.test(name)
const isPrivate = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)

export function buildConnectInfo({ hostId, name, organization, port, bindHost, localIPs, tailscaleStatus, tailscaleServe, publicUrls = [], code }: ConnectInput): ConnectInfo {
  let urls: string[] = []
  for (const u of publicUrls) {
    const clean = String(u || '').replace(/\/+$/, '')
    if (/^https:\/\/[^/\s]+$/.test(clean) && !urls.includes(clean)) urls.push(clean)
  }

  // Only when port 443 really reaches this server: on mac-mini it is another service
  const dnsName = String(tailscaleStatus?.Self?.DNSName || '').replace(/\.$/, '')
  const proxy = dnsName && tailscaleServe?.Web?.[`${dnsName}:443`]?.Handlers?.['/']?.Proxy
  if (typeof proxy === 'string') {
    try {
      if (Number(new URL(proxy).port) === port && !urls.includes(`https://${dnsName}`)) urls.push(`https://${dnsName}`)
    } catch { /* not a URL: leave the address out */ }
  }

  const listening = (ip: string) => bindHost === '0.0.0.0' || bindHost === '::' || bindHost === ip
  const tailscaleIPs: string[] = (tailscaleStatus?.Self?.TailscaleIPs || []).filter((ip: string) => isTailscale(ip))
  const lan = localIPs.filter(a => isPrivate(a.ip) && !isVirtual(a.interface)).map(a => a.ip)
  const ips = [...tailscaleIPs, ...localIPs.map(a => a.ip).filter(isTailscale), ...lan]
  for (const ip of new Set(ips)) {
    if (listening(ip)) urls.push(`http://${ip}:${port}`)
  }

  const v = code ? 2 : 1
  const insecureUrls = code ? urls.filter(u => !tokenSafeUrl(u)) : []
  if (code) urls = urls.filter(u => tokenSafeUrl(u))
  const params = [['v', String(v)], ['id', hostId], ['name', name], ...(organization ? [['org', organization]] : []), ...urls.map(u => ['u', u]), ...(code ? [['code', code]] : [])]
  const link = `aimaestro://connect?${params.map(([k, val]) => `${k}=${encodeURIComponent(val)}`).join('&')}`
  return { v, hostId, name, ...(organization ? { organization } : {}), urls, ...(insecureUrls.length ? { insecureUrls } : {}), link }
}
