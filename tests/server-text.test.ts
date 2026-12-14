/** Text from the server on a Spanish screen (F152): lib/server-text.ts */
import { describe, it, expect, vi } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'

let lang = 'es'
vi.mock('@/lib/i18n/languages', async (original) => {
  const real = await original<typeof import('@/lib/i18n/languages')>()
  const es = real.makeT('es', (await real.LANGUAGES.es.load()).default)
  return { ...real, getT: () => (lang === 'es' ? es : real.ENGLISH) }
})

import { serverText, SERVER_TEXTS } from '@/lib/server-text'
import { fleetChecks } from '@/lib/doctor-fleet'
import { checkExternalPull, checkAppVersion, checkCrossOrigin, checkPolicyRules, checkModules, checkAgentFolders, checkLegacyBootEntry, checkAddressRules } from '@/services/doctor-checks'
import { agentNotFound, operationFailed } from '@/services/service-errors'
import type { Agent } from '@/types/agent'

const ROOT = path.join(__dirname, '..')

describe('serverText', () => {
  it('translates what it knows and leaves the rest', () => {
    expect(serverText('This agent is being started right now; try again in a moment')).toBe('Este agente se está iniciando; intente de nuevo en un momento')
    expect(serverText('Something nobody translated: 3')).toBe('Something nobody translated: 3')
    expect(serverText('npm ERR! a || b')).toBe('npm ERR! a || b')
    expect(serverText(undefined)).toBeUndefined()
    expect(serverText(null)).toBeNull()
    expect(serverText('')).toBe('')
  })
  it('keeps the values, and translates a reason inside a text', () => {
    expect(serverText((agentNotFound('a-{x}').data as { message: string }).message)).toBe("No se encontró el agente 'a-{x}'")
    expect(serverText((operationFailed('wake agent', 'tmux: no\nserver').data as { message: string }).message)).toBe('No se pudo despertar al agente: tmux: no\nserver')
    expect(serverText('Not sent to pas-lola: there is unsent text in its terminal')).toBe('No se envió a pas-lola: hay texto sin enviar en su terminal')
    expect(serverText('Its name hint /w/.claude/settings.local.json names "bob", which is not an agent: AMP commands run in this folder outside AI Maestro act as that agent'))
      .toContain('nombra a "bob", que no es un agente')
    // A name is a name, also when it is a word of the screens
    expect(serverText('Deleted Settings; a backup is in ~/.aimaestro/backups/agents/')).toContain('Se eliminó Settings;')
  })
  it('the more exact text wins', () => {
    expect(serverText('claude --version did not answer in 8 s (used by bob)')).toBe('claude --version no respondió en 8 s (lo usan: bob)')
    expect(serverText('The policy file loads (version 1, rules in order, 2 rule(s), 3 test(s) pass)')).toContain('reglas en orden, 2 regla(s)')
  })
  it('changes nothing in English', () => {
    lang = 'en'
    for (const text of SERVER_TEXTS) expect(serverText(text)).toBe(text)
    lang = 'es'
  })
  it('translates what the Doctor really says', () => {
    const gone = { id: 'a', name: 'bob', workingDirectory: '/no/such/folder' } as unknown as Agent
    const checks = [
      ...fleetChecks([{ hostId: 'a', report: { schema: 2, version: '1.0.0', checks: [] } as never }, { hostId: 'b', report: { schema: 2, version: '1.0.1', checks: [] } as never }, { hostId: 'c', error: 'x' }]).a,
      ...fleetChecks(['a', 'b'].map(hostId => ({ hostId, report: { schema: 2, version: '1.0.1', checks: [checkExternalPull([{ id: 'x', name: 'bob' } as Agent], () => true)] } as never }))).a,
      checkExternalPull([], () => true),
      checkAppVersion('1.0.0', '1.0.1'), checkAgentFolders([gone]), checkAgentFolders([]), checkModules(null), checkModules([]),
      checkModules([{ name: 'm', version: '1', loaded: false, error: 'bad' }]),
      checkCrossOrigin({ mode: 'audit', total: 2, entries: [{ reason: 'r', path: '/p', method: 'GET', origin: null, host: 'h', count: 2, last: 0 }] }),
      checkCrossOrigin({ mode: 'enforce', total: 0, entries: [] }),
      checkPolicyRules({ file: '/f', rules: [], lint: [], tests: [] }), checkPolicyRules({ file: '/f', version: 2, rules: [1], lint: [], tests: [], writable: ['/f'] }),
      checkLegacyBootEntry('darwin', ROOT),
      checkAddressRules([], 0, '/no/such/address-warnings.jsonl', [{ home: 'host-a', names: ['lola'] }]),
    ]
    const texts = checks.flatMap(c => [c.message, ...(c.hint ? [c.hint] : []), ...(c.items || []).flatMap(i => [i.message, ...(i.fix ? [i.fix.label, i.fix.confirm] : [])])])
    expect(texts.length).toBeGreaterThan(15)
    expect(texts.filter(x => serverText(x) === x)).toEqual([])
  })
})

/** The English lives in the code that answers; a change there must change the key here, or the Spanish is lost in silence */
it('every text in the list is still in the source', () => {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'app', 'components', 'hooks', 'lib', 'services', 'server.mjs'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter(f => /\.(tsx?|mjs)$/.test(f) && f !== 'lib/server-text.ts' && !f.startsWith('lib/i18n/') && fs.existsSync(path.join(ROOT, f)))
  const source = files.map(f => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n')
    .replace(/(['"`])\s*\+\s*(?:\/\/.*\n\s*)?(['"`])/g, '') // 'a' + 'b'
    .replace(/\\(['"`])/g, '$1')
  // services/service-errors.ts builds these from its arguments; the browser writes the last ones
  const built = [/^Failed to (.+?)(: \{error\})?$/, /^(.+?)(?: '\{name\}')? (?:has been deleted|not found|already exists)$/]
  const browser = ['Failed to fetch', 'Load failed', 'signal timed out']
  const lost = SERVER_TEXTS.filter(key => {
    if (browser.includes(key)) return false
    // A sentence put together from parts is checked part by part
    if (key.split(/\{\w+\}|[(),.;:] | [(—]/).map(p => p.trim().replace(/[).:]$/, '')).filter(p => p.length > 3).every(p => source.includes(p))) return false
    const arg = built.map(re => re.exec(key)?.[1]).find(Boolean)
    return !(arg && new RegExp(`(?:operationFailed|notFound|alreadyExists|gone)\\(['"]${arg}['"]`).test(source))
  })
  expect(lost).toEqual([])
})
