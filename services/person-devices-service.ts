/**
 * Person Devices Service
 *
 * An app tells a host "this device is person X" (PUT, repeated as a heartbeat). The host lists its
 * devices with an online flag. A person is online when any host has a recently seen device for them;
 * the People page asks every host. Routes are thin wrappers.
 */

import { loadDevices, getDevice, upsertDevice, removeDevice, isDeviceId, setKeyStatus, ONLINE_WINDOW_MS } from '@/lib/person-devices-registry'
import { rawKeyToHex, keyFingerprint } from '@/lib/person-signing'
import { isPersonId } from '@/lib/people-registry'
import { getSelfHostId } from '@/lib/hosts-config'
import { type ServiceResult, notFound, invalidField, missingField, operationFailed } from '@/services/service-errors'
import { PUSH_TYPES, type PersonDevice, type PersonDeviceRecord, type PushType, type DeviceKeyRecord, type DeviceRing, type WidgetPush } from '@/types/person-device'

const MAX_TEXT = 80

/** What Expo issues: ExponentPushToken[...] or ExpoPushToken[...] */
const EXPO_TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{8,128}\]$/

/** A BCP 47 language tag: es, es-CO, zh-Hans-CN */
const LANGUAGE_TAG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/

const record = (d: PersonDevice, now = Date.now()): PersonDeviceRecord => ({
  ...(({ pushToken: _t, ring: _r, widgetPush: _w, ...rest }) => rest)(d),
  ...(d.ring && { ringKind: d.ring.kind }),
  ...(d.widgetPush && { widgetPushEnabled: true }),
  pushEnabled: !!d.pushToken && !!d.pushTypes?.length,
  ...(d.key && { keyFingerprint: keyFingerprint(d.key.publicKey) ?? undefined }),
  hostId: getSelfHostId(),
  online: now - new Date(d.lastSeenAt).getTime() <= ONLINE_WINDOW_MS,
})

export function listDevices(opts: { personId?: string | null } = {}): ServiceResult<{ devices: PersonDeviceRecord[] }> {
  const all = loadDevices().filter(d => !opts.personId || d.personId === opts.personId)
  return { data: { devices: all.map(d => record(d)) }, status: 200 }
}

export function pairDevice(deviceId: string, params: Record<string, unknown>): ServiceResult<{ device: PersonDeviceRecord }> {
  if (!isDeviceId(deviceId)) return invalidField('deviceId', 'deviceId must be 8 to 64 letters, digits, hyphens or underscores')
  if (params.personId === undefined || params.personId === '') return missingField('personId')
  if (!isPersonId(params.personId)) return invalidField('personId', 'personId must be an id from GET /api/people')
  const text: Record<string, string> = {}
  for (const k of ['personName', 'deviceName', 'platform', 'appVersion']) {
    if (params[k] === undefined) continue
    if (typeof params[k] !== 'string' || (params[k] as string).length > MAX_TEXT) return invalidField(k, `${k} must be text of at most ${MAX_TEXT} characters`)
    text[k] = (params[k] as string).trim()
  }
  // pushToken null (or pushTypes []) clears; absent leaves what is stored, so a heartbeat without them changes nothing
  const push: { pushToken?: string | null; pushTypes?: PushType[] } = {}
  if (params.pushToken !== undefined) {
    if (params.pushToken !== null && (typeof params.pushToken !== 'string' || !EXPO_TOKEN.test(params.pushToken))) return invalidField('pushToken', 'pushToken must be an Expo push token or null')
    push.pushToken = params.pushToken as string | null
  }
  if (params.pushTypes !== undefined) {
    if (!Array.isArray(params.pushTypes) || !params.pushTypes.every(t => (PUSH_TYPES as readonly unknown[]).includes(t))) return invalidField('pushTypes', `pushTypes must list only: ${PUSH_TYPES.join(', ')}`)
    push.pushTypes = [...new Set(params.pushTypes as PushType[])]
  }
  if (push.pushTypes && !push.pushTypes.length) push.pushToken = null
  // The language of its notifications: absent leaves what is stored, null clears
  const { language } = params
  if (language !== undefined && language !== null && (typeof language !== 'string' || language.length > 35 || !LANGUAGE_TAG.test(language))) {
    return invalidField('language', 'language must be null or a language tag such as es or es-CO')
  }
  // How a call rings this phone (F033): absent leaves what is stored, null clears
  let ring: DeviceRing | null | undefined
  if (params.ring !== undefined) {
    ring = parseRing(params.ring)
    if (ring === undefined) return invalidField('ring', 'ring must be null, {kind:"expo-data"} or {kind:"apns-voip", url:"https://...", ring:"<token>"}')
  }
  // The device's signing key (AMP spec 13): it starts pending until approved on the dashboard
  // Wakes the widgets when "needs you" changes: absent leaves what is stored, null clears
  let widgetPush: WidgetPush | null | undefined
  if (params.widgetPush !== undefined) {
    widgetPush = parseWidgetPush(params.widgetPush)
    if (widgetPush === undefined) return invalidField('widgetPush', 'widgetPush must be null or {url:"https://...", token:"<sealed token>"}')
  }
  if (params.publicKey !== undefined && (typeof params.publicKey !== 'string' || !rawKeyToHex(params.publicKey))) {
    return invalidField('publicKey', 'publicKey must be a raw 32-byte Ed25519 public key, base64')
  }
  try {
    return { data: { device: record(upsertDevice(deviceId, { personId: params.personId, ...text, ...push, language: language as string | null | undefined, ring, widgetPush, publicKey: params.publicKey as string | undefined })) }, status: 200 }
  } catch (error) {
    return operationFailed('pair device', (error as Error).message)
  }
}

/** A valid ring setting, null to clear, or undefined when it is malformed */
export function parseRing(v: unknown): DeviceRing | null | undefined {
  if (v === null) return null
  if (!v || typeof v !== 'object') return undefined
  const r = v as Record<string, unknown>
  if (r.kind === 'expo-data') return { kind: 'expo-data' }
  if (r.kind !== 'apns-voip' || typeof r.url !== 'string' || typeof r.ring !== 'string' || !r.ring || r.ring.length > 4096) return undefined
  try {
    if (new URL(r.url).protocol !== 'https:') return undefined
  } catch { return undefined }
  return { kind: 'apns-voip', url: r.url, ring: r.ring }
}

/** A valid widget push setting, null to clear, or undefined when it is malformed */
export function parseWidgetPush(v: unknown): WidgetPush | null | undefined {
  if (v === null) return null
  if (!v || typeof v !== 'object') return undefined
  const w = v as Record<string, unknown>
  if (typeof w.url !== 'string' || typeof w.token !== 'string' || !w.token || w.token.length > 4096) return undefined
  try {
    if (new URL(w.url).protocol !== 'https:') return undefined
  } catch { return undefined }
  return { url: w.url, token: w.token }
}

export function unpairDevice(deviceId: string): ServiceResult<{ success: boolean }> {
  if (!isDeviceId(deviceId) || !getDevice(deviceId)) return notFound('Device', deviceId)
  return removeDevice(deviceId) ? { data: { success: true }, status: 200 } : notFound('Device', deviceId)
}

/**
 * The operator approves or revokes a device's signing key from the dashboard. keyId must be the
 * device's current key, so an approval never lands on a key that was swapped in after it was shown.
 */
export function setDeviceKey(deviceId: string, params: Record<string, unknown>, status: 'active' | 'revoked'): ServiceResult<{ key: DeviceKeyRecord }> {
  if (!isDeviceId(deviceId) || !getDevice(deviceId)) return notFound('Device', deviceId)
  if (typeof params.keyId !== 'string' || !params.keyId) return missingField('keyId')
  const key = setKeyStatus(deviceId, params.keyId, status)
  if (!key) return invalidField('keyId', status === 'active' ? 'Not this device\'s current key, or it was revoked' : 'Not this device\'s current key')
  return { data: { key }, status: 200 }
}
