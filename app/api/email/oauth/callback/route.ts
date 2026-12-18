import { emailOAuthCallback } from '@/services/email-oauth-service'

export const dynamic = 'force-dynamic'

/** GET /api/email/oauth/callback: the provider's redirect on loopback (the code stays on the server) */
export async function GET(request: Request) {
  const { status, html } = await emailOAuthCallback(new URL(request.url).searchParams, request.headers.get('accept-language'))
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } })
}
