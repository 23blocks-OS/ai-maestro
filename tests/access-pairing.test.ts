// The phone app's one-time pairing code (F058): issued only with a token, works once, for 10 minutes
import { describe, it, expect } from 'vitest'
import { createAccessGate, isOpenPath, PAIR_PATH, PAIR_TTL_MS } from '@/lib/access-token.mjs'

const gate = (token: string, clock = { t: 0 }) => createAccessGate({ getToken: () => token, env: {}, now: () => clock.t, log: () => {} })

describe('pairing codes', () => {
  it('a code is traded for the token once', () => {
    const g = gate('SECRET')
    const code = g.issuePairCode()!
    expect(code.length).toBeGreaterThanOrEqual(32)
    expect(g.redeemPairCode(code)).toBe('SECRET')
    expect(g.redeemPairCode(code)).toBeNull()
  })

  it('expires after ten minutes, and a wrong or empty code gives nothing', () => {
    const clock = { t: 0 }
    const g = gate('SECRET', clock)
    const code = g.issuePairCode()!
    clock.t += PAIR_TTL_MS + 1
    expect(g.redeemPairCode(code)).toBeNull()
    expect(g.redeemPairCode('nope')).toBeNull()
    expect(g.redeemPairCode('')).toBeNull()
    expect(g.redeemPairCode(undefined as any)).toBeNull()
  })

  it('no token, no code: a host with only a verifier module or none has nothing to hand out', () => {
    expect(gate('').issuePairCode()).toBeNull()
  })

  it('keeps at most 20 live codes, the oldest goes first', () => {
    const g = gate('SECRET')
    const first = g.issuePairCode()!
    const rest = Array.from({ length: 20 }, () => g.issuePairCode()!)
    expect(g.redeemPairCode(first)).toBeNull()
    expect(g.redeemPairCode(rest[19])).toBe('SECRET')
  })

  it('the pair endpoint is open: the phone has no token yet', () => {
    expect(isOpenPath(PAIR_PATH)).toBe(true)
  })
})
