/**
 * POST /api/agents/import/seal-key — a one-time X25519 key for one incoming transfer (lib/transfer-seal.ts).
 * The source seals the agent's private key to it; POST /api/agents/import opens it once.
 */

import { NextResponse } from 'next/server'
import { issueSealKey } from '@/lib/transfer-seal'

export async function POST() {
  return NextResponse.json(issueSealKey())
}
