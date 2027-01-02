/** The Claude Code sign-in card (lib/pane-login.mjs). Fixtures: real captures of Claude Code 2.1.347 (URL query replaced). */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { parseLoginScreen, isAllowedLoginUrl, validLoginCode, codeFieldText, typeLoginCode, LOGIN_SCREEN_GONE, LOGIN_CODE_INVALID } from '@/lib/pane-login.mjs'
import { cardFromPaneText } from '@/lib/chat-verify.mjs'
import { parsePermissionMenu } from '@/lib/pane-permission.mjs'

const fixture = (name: string) => fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/claude-2.1.347', name), 'utf8')
const SIGNIN = fixture('login-signin.txt') // 80 columns: the URL fits one line
const WRAPPED = fixture('login-signin-wrapped.txt') // 50 columns: Ink broke the URL with a real newline
const BAD_CODE = fixture('login-bad-code.txt')
const METHOD = fixture('login-method.txt')
const URL = 'https://claude.ai/oauth/authorize?z-EXAMPLEabcdefgEXAMPLE_hijklmnopqrstuvwxyz01'

// The other wording in the 2.1.347 binary, built from its strings (not captured)
const PASTE_INLINE = [
  ' Browser didn\'t open? Use the URL below to sign in',
  '',
  ' https://platform.claude.com/oauth/authorize?code=true&client_id=00000000-0000-0000-0000-000000000000&response_',
  ' type=code&state=abc',
  '',
  ' The browser can\'t return the sign-in to Claude Code automatically. After you sign in, paste the code shown.',
  '',
  ' Paste code here > ',
  '',
].join('\n')

describe('parseLoginScreen', () => {
  it('reads the real sign-in screen', () => {
    expect(parseLoginScreen(SIGNIN)).toEqual({ url: URL })
  })

  it('rebuilds a URL that Ink wrapped onto two lines', () => {
    expect(WRAPPED).toContain('authorize?z-EXAMPLEabcdefg\nEXAMPLE_')
    expect(parseLoginScreen(WRAPPED)).toEqual({ url: URL })
  })

  it.each([
    ["  Browser didn't open? Use the URL below to", '  sign in (c to copy)'], // 48 columns, as seen on a real agent (2.1.x)
    ["  Browser didn't open? Use", '  the URL below to sign', '  in (c to copy)'],
  ])('reads the screen when a narrow pane breaks the sentence itself: %s', (...sentence) => {
    const pane = ['❯ /login', '', '────────', '  Login', '', ...sentence, '', 'https://claude.ai/oauth/authorize?z-EXAMPLEabcdefg',
      'EXAMPLE_hijklmnopqrstuvwxyz01', '', '  Paste code here if prompted', '  >', '', '  esc to cancel', ''].join('\n')
    expect(parseLoginScreen(pane)).toEqual({ url: URL })
  })

  it('reads the "Paste code here > " wording', () => {
    expect(parseLoginScreen(PASTE_INLINE)?.url).toBe('https://platform.claude.com/oauth/authorize?code=true&client_id=00000000-0000-0000-0000-000000000000&response_type=code&state=abc')
  })

  it("carries Claude Code's own error after a bad code", () => {
    expect(parseLoginScreen(BAD_CODE)).toEqual({ url: URL, error: "That doesn't look like the full code. Copy all of it, including the # in the middle." })
  })

  it('refuses a URL off the allowlist (a pane is untrusted text)', () => {
    expect(parseLoginScreen(SIGNIN.replace('https://claude.ai/', 'https://claude.ai.example.com/'))).toBeNull()
    expect(parseLoginScreen(SIGNIN.replace('https://claude.ai/oauth/', 'https://claude.ai/files/'))).toBeNull()
  })

  it('is no card once the screen is over (stale scrollback)', () => {
    expect(parseLoginScreen(SIGNIN + '\n Login successful. Press Enter to continue…\n')).toBeNull()
    expect(parseLoginScreen(SIGNIN + '\n● Done.\n\n❯ \n')).toBeNull()
    expect(parseLoginScreen(SIGNIN + '\n' + 'x\n'.repeat(10))).toBeNull()
    expect(parseLoginScreen(METHOD)).toBeNull()
  })
})

describe('isAllowedLoginUrl', () => {
  it.each([
    'https://claude.ai/oauth/authorize?x=1',
    'https://claude.com/cai/oauth/authorize?x=1',
    'https://platform.claude.com/oauth/authorize?x=1',
    'https://console.anthropic.com/oauth/authorize?x=1',
  ])('accepts %s', (u) => expect(isAllowedLoginUrl(u)).toBe(true))

  it.each([
    'http://claude.ai/oauth/authorize',
    'https://evilclaude.ai/oauth/authorize',
    'https://claude.ai.evil.com/oauth/authorize',
    'https://notanthropic.com/oauth/authorize',
    'https://user@claude.ai/oauth/authorize',
    'https://claude.ai:8443/oauth/authorize',
    'https://claude.ai/login',
    'javascript:alert(1)//claude.ai/oauth',
    'https://claude.ai/oauth/a b',
  ])('refuses %s', (u) => expect(isAllowedLoginUrl(u)).toBe(false))
})

describe('validLoginCode', () => {
  it('trims and accepts the code charset', () => expect(validLoginCode('  abcDEF_12-3.x~#state99 \n')).toBe('abcDEF_12-3.x~#state99'))
  it.each(['', '   ', 'abc def', 'abc;rm -rf', 'abc\nx', '$(id)', 'x'.repeat(513)])('refuses %j', (c) => expect(validLoginCode(c)).toBeNull())
})

describe('cardFromPaneText', () => {
  it('makes a login card for Claude Code only', () => {
    expect(cardFromPaneText(SIGNIN, 'claude')).toMatchObject({ status: 'login_required', login: { url: URL }, cardId: URL })
    expect(cardFromPaneText(SIGNIN, 'codex')).toBeNull()
  })

  it('shows the login-method menu as a question card', () => {
    const card = parsePermissionMenu(METHOD)
    expect(card?.message).toBe('Select login method:')
    expect(card?.options.map((o: { key: string }) => o.key)).toEqual(['1', '2', '3'])
  })
})

describe('typeLoginCode', () => {
  function pane(screens: string[]) {
    const sent: Array<[string, unknown?]> = []
    let n = 0
    return {
      sent,
      io: {
        capture: () => screens[Math.min(n++, screens.length - 1)],
        type: (t: string) => { sent.push(['type', t]) },
        press: (k: string, r?: number) => { sent.push([k, r]) },
      },
    }
  }

  it('types the code, presses Enter and reports signed in when the screen is gone', async () => {
    const p = pane([SIGNIN, '❯ \n'])
    expect(await typeLoginCode(' abc#def ', URL, p.io, { settleMs: 0 })).toEqual({ ok: true, signedIn: true })
    expect(p.sent).toEqual([['type', 'abc#def'], ['Enter', undefined]])
  })

  it('refuses to type when the sign-in screen is gone or is another sign-in', async () => {
    const gone = pane(['● Done.\n\n❯ \n'])
    expect(await typeLoginCode('abc#def', URL, gone.io, { settleMs: 0 })).toEqual({ ok: false, error: LOGIN_SCREEN_GONE })
    const other = pane([SIGNIN])
    expect(await typeLoginCode('abc#def', 'https://claude.ai/oauth/authorize?older', other.io, { settleMs: 0 })).toEqual({ ok: false, error: LOGIN_SCREEN_GONE })
    expect([...gone.sent, ...other.sent]).toEqual([])
  })

  it('refuses an invalid code without touching the pane', async () => {
    const p = pane([SIGNIN])
    expect(await typeLoginCode('a b', URL, p.io, { settleMs: 0 })).toEqual({ ok: false, error: LOGIN_CODE_INVALID })
    expect(p.sent).toEqual([])
  })

  it("clears a field that holds text and returns Claude Code's error", async () => {
    const typed = SIGNIN.replace(/^ >\s*$/m, ' > ***************l-code')
    expect(codeFieldText(typed)).toBe('***************l-code')
    expect(codeFieldText(SIGNIN)).toBe('')
    const p = pane([typed, BAD_CODE])
    const r = await typeLoginCode('abcdef', URL, p.io, { settleMs: 0 })
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/full code/)
    expect(p.sent[0]).toEqual(['BSpace', 600])
  })
})
