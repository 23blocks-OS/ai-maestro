/**
 * Settings → Email, phase 2: Sign in with Google and Microsoft (docs/design/email-page.md 9.1, lib/email-oauth.ts).
 *
 *   POST /api/email/oauth/start     { provider, address, method?, clientId?, clientSecret?, tenant?, mailbox? } -> startEmailOAuth
 *   GET  /api/email/oauth/callback  ?code&state (the provider's redirect, loopback only)                     -> emailOAuthCallback
 *   POST /api/email/oauth/paste     { flow, url }  (the address bar of the tab the provider sent back)         -> pasteEmailOAuth
 *   POST /api/email/oauth/poll      { flow }       (device code: one provider call per interval at most)       -> pollEmailOAuth
 *
 * Answers carry the flow's handle, its status and, for the device code, the code the person types. Never the state,
 * the PKCE verifier, the device code, a client secret or a token. The connect call (POST /api/email/mailboxes with
 * `oauthFlow`) takes the refresh token from the flow into the vault.
 */

import {
  MICROSOFT_SHARED_CLIENT_ID, MICROSOFT_SHARED_TENANT, authorizationUrl, claimState, dropFlow, exchangeCode, getFlow, isClientSecret, isGoogleClientId,
  isMicrosoftClientId, isMicrosoftTenant, newFlow, parsePasteBack, pollDeviceCode, publicFlow, redirectUri, startDeviceCode, type OAuthClient,
} from '@/lib/email-oauth'
import { isAddress, loadEmailSettings } from '@/lib/email-settings'
import { gatewayHas } from '@/lib/email-gateway'
import { callbackPage } from '@/lib/email-oauth-page'
import { emailDeps, mailboxCredential } from '@/services/email-gateway-service'
import { invalidField, notFound, serviceError, type ServiceResult } from '@/services/service-errors'

type FlowView = ReturnType<typeof publicFlow> & { authUrl?: string }

/** The client of a new flow: typed by the person, the shared Microsoft app, or the one a mailbox already uses (sign in again) */
async function clientFor(body: any, provider: 'google' | 'microsoft'): Promise<OAuthClient | ServiceResult<never>> {
  const s = loadEmailSettings()
  const mb = typeof body?.mailbox === 'string' ? s.mailboxes.find(m => m.name === body.mailbox) : undefined
  if (body?.mailbox !== undefined && !mb) return notFound('Mailbox', String(body.mailbox))
  // Sign in again with the mailbox's own app: the client secret comes from the vault, not from the page
  if (mb?.auth?.provider === provider && body?.clientId === undefined) {
    // The mailbox's app signs in only the mailbox's own address
    if (String(body?.address ?? '').toLowerCase() !== mb.address.toLowerCase()) return invalidField('address', 'Sign in again with this address')
    const cred = await mailboxCredential(s, mb)
    return { provider, clientId: mb.auth.clientId, ...(mb.auth.tenant ? { tenant: mb.auth.tenant } : {}), ...(cred && 'oauth' in cred && cred.oauth.client_secret ? { clientSecret: cred.oauth.client_secret } : {}) }
  }
  if (provider === 'google') {
    if (!isGoogleClientId(body?.clientId)) return invalidField('clientId', 'Paste the client ID (it ends in .apps.googleusercontent.com)')
    if (!isClientSecret(body?.clientSecret)) return invalidField('clientSecret', 'Paste the client secret')
    return { provider, clientId: body.clientId, clientSecret: body.clientSecret }
  }
  if (body?.clientId === undefined && MICROSOFT_SHARED_CLIENT_ID) return { provider, clientId: MICROSOFT_SHARED_CLIENT_ID, tenant: MICROSOFT_SHARED_TENANT }
  if (!isMicrosoftClientId(body?.clientId)) return invalidField('clientId', 'Paste the Application (client) ID')
  if (!isMicrosoftTenant(body?.tenant)) return invalidField('tenant', 'Paste the Directory (tenant) ID')
  return { provider, clientId: body.clientId, tenant: body.tenant }
}

const DEVICE_WORDS: Record<string, string> = {
  blocked: 'Your organization does not allow sign-in with a code here.',
  'admin-consent': 'An administrator of your organization must allow this app once.',
  'client-refused': 'Microsoft does not know this app, or it does not allow public client flows.',
  network: 'Could not reach Microsoft. Check the internet connection of this computer.',
  refused: 'Microsoft refused the sign-in with a code.',
}

/** Starts in the last minute: a page in a loop cannot flood the provider under the app's client id */
const STARTS_PER_MINUTE = 10
let starts: number[] = []

export async function startEmailOAuth(body: any): Promise<ServiceResult<FlowView>> {
  const now = emailDeps.now()
  starts = starts.filter(t => t > now - 60_000)
  if (starts.length >= STARTS_PER_MINUTE) return serviceError('rate_limited', 'Too many sign-ins were started. Wait a minute and try again.', 429)
  starts.push(now)
  const provider = body?.provider
  if (provider !== 'google' && provider !== 'microsoft') return invalidField('provider', 'Google or Microsoft')
  const address = typeof body?.address === 'string' ? body.address.trim().toLowerCase() : body?.address
  if (!isAddress(address)) return invalidField('address', 'Enter one email address')
  // Google has no device code for mail scopes (spec 9.1)
  const method = body?.method === undefined ? (provider === 'microsoft' ? 'device' : 'code') : body.method
  if (method !== 'code' && !(method === 'device' && provider === 'microsoft')) return invalidField('method', 'code, or device for Microsoft')
  if (!gatewayHas('oauth', loadEmailSettings().gateway.version)) {
    return serviceError('not_initialized', 'The installed email service cannot sign in with Google or Microsoft. Update it first.', 409)
  }
  const client = await clientFor(body, provider)
  if ('status' in client) return client
  const f = newFlow({ client, address, method, redirectUri: redirectUri(provider, emailDeps.maestroPort()), now: emailDeps.now() })
  if (method === 'device') {
    const started = await startDeviceCode(f, emailDeps.fetch, emailDeps.now())
    if (!started.ok) {
      dropFlow(f.id)
      // The page falls back to the code flow with paste-back
      return serviceError('external_provider', DEVICE_WORDS[started.error] ?? DEVICE_WORDS.refused, 502, { details: { code: started.error, fallback: 'code' } })
    }
    return { data: publicFlow(f), status: 200 }
  }
  return { data: { ...publicFlow(f), authUrl: authorizationUrl(f) }, status: 200 }
}

/** The provider's redirect on loopback: finish the flow here, tell the person to go back to the page. Nothing is reflected. */
export async function emailOAuthCallback(query: URLSearchParams, acceptLanguage: string | null): Promise<{ status: number; html: string }> {
  const parsed = parsePasteBack(`?${query.toString()}`)
  if (parsed && 'error' in parsed) {
    const f = claimState(query.get('state'), undefined, emailDeps.now())
    if (f) { f.status = 'failed'; f.error = parsed.error === 'access_denied' ? 'declined' : 'refused' }
    return { status: 200, html: await callbackPage(f ? 'declined' : 'unknown', acceptLanguage) }
  }
  const f = parsed ? claimState(parsed.state, undefined, emailDeps.now()) : null
  // Another AI Maestro's sign-in (the browser's own computer runs one too), an old tab, or a second load
  if (!parsed || !f) return { status: 400, html: await callbackPage('unknown', acceptLanguage) }
  await exchangeCode(f, parsed.code, emailDeps.fetch, emailDeps.now())
  return { status: 200, html: await callbackPage(f.status === 'signed-in' ? 'signed-in' : 'failed', acceptLanguage) }
}

/** The paste-back: the address of the tab that could not load. Its state must be this flow's. */
export async function pasteEmailOAuth(body: any): Promise<ServiceResult<FlowView>> {
  const f = getFlow(body?.flow, emailDeps.now())
  if (!f) return serviceError('not_found', 'This sign-in expired. Start again.', 404)
  if (f.method !== 'code' || f.status !== 'waiting') return { data: publicFlow(f), status: 200 }
  const parsed = parsePasteBack(body?.url)
  if (!parsed) return invalidField('url', 'Paste the whole address from the address bar of the tab that did not load')
  if ('error' in parsed) {
    // Only this flow's own tab can cancel it
    if (!parsed.state || !claimState(parsed.state, f.id, emailDeps.now())) return serviceError('invalid_state', 'This address is from another sign-in. Use the tab this page opened last.', 409, { field: 'url' })
    f.status = 'failed'
    f.error = parsed.error === 'access_denied' ? 'declined' : 'refused'
    return { data: publicFlow(f), status: 200 }
  }
  if (!claimState(parsed.state, f.id, emailDeps.now())) return serviceError('invalid_state', 'This address is from another sign-in. Use the tab this page opened last.', 409, { field: 'url' })
  await exchangeCode(f, parsed.code, emailDeps.fetch, emailDeps.now())
  return { data: publicFlow(f), status: 200 }
}

export async function pollEmailOAuth(body: any): Promise<ServiceResult<FlowView>> {
  const f = getFlow(body?.flow, emailDeps.now())
  if (!f) return serviceError('not_found', 'This sign-in expired. Start again.', 404)
  if (f.method === 'device') await pollDeviceCode(f, emailDeps.fetch, emailDeps.now())
  return { data: publicFlow(f), status: 200 }
}
