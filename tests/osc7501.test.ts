// F136: OSC 7501 status reports from a pane → the hook vocabulary getActivity reads
import { describe, it, expect } from 'vitest'
import { createParser, parseReport, toHookStatus, pipePaneArgs, reportsUnasked } from '@/lib/osc7501.mjs'
import { normalizeActivityStatus } from '@/lib/agent-presence'

const ESC = '\x1b', BEL = '\x07'
const collect = (chunks: string[]) => {
  const got: any[] = []
  const feed = createParser((r: any) => got.push(r))
  chunks.forEach(feed)
  return got
}

describe('OSC 7501 parser', () => {
  it('reads both terminators, around ordinary output, in split chunks', () => {
    const stream = `hello ${ESC}]7501;state=working:app=codex${ESC}\\ text ${ESC}]7501;state=blocked:app=claude:kind=permission:msg=${Buffer.from('rm -rf build').toString('base64')}${BEL} more`
    for (const size of [1, 3, 7, stream.length]) {
      const chunks = stream.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'))!
      expect(collect(chunks)).toEqual([
        { state: 'working', app: 'codex', kind: undefined, msg: undefined },
        { state: 'blocked', app: 'claude', kind: 'permission', msg: 'rm -rf build' },
      ])
    }
  })

  it('drops queries, unknown states, oversized reports and control characters in msg', () => {
    const ctl = Buffer.from('a\x1b[31mb').toString('base64')
    expect(collect([
      `${ESC}]7501;?${BEL}`,
      `${ESC}]7501;state=dancing${BEL}`,
      `${ESC}]7501;state=working:msg=${'A'.repeat(5000)}`, 'x'.repeat(100),
      `${ESC}]7501;state=idle:msg=${ctl}${BEL}`,
    ])).toEqual([{ state: 'idle', app: undefined, kind: undefined, msg: undefined }])
  })

  it('a bad base64 msg does not drop the state', () => {
    expect(parseReport('state=done:msg=%%%')?.state).toBe('done')
  })
})

describe('OSC 7501 states → agent status', () => {
  const status = (state: string, kind?: string) => {
    const h = toHookStatus({ state, kind })
    return normalizeActivityStatus(h.hookStatus, h.notificationType)
  }
  it('working is Working, blocked is Needs you, the rest is Ready', () => {
    expect(status('working')).toBe('active')
    expect(status('blocked', 'permission')).toBe('waiting')
    expect(status('blocked', 'question')).toBe('waiting')
    expect(status('blocked')).toBe('waiting')
    for (const s of ['idle', 'done', 'error']) expect(status(s)).toBe('idle')
    expect(toHookStatus({ state: 'clear' }).hookStatus).toBe('ended')
  })
})

describe('the pipe-pane command', () => {
  it('validates the session name and quotes the paths', () => {
    expect(pipePaneArgs('codex-1', '/usr/bin/node', '/a b/reader.mjs', '23000'))
      .toEqual(['pipe-pane', '-o', '-t', 'codex-1', "exec '/usr/bin/node' '/a b/reader.mjs' codex-1 23000"])
    expect(() => pipePaneArgs('x;rm -rf ~', '/n', '/r')).toThrow()
    expect(() => pipePaneArgs('ok', "/n'; rm", '/r')).toThrow()
  })
  it('only programs that report unasked get a reader', () => {
    expect(reportsUnasked('codex')).toBe(true)
    expect(reportsUnasked('Codex')).toBe(true)
    expect(reportsUnasked('claude-code')).toBe(false)
  })
})
