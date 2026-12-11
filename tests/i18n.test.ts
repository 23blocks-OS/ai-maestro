/** The interface in other languages (F152): lib/i18n, docs/SPEC-LANGUAGES.md */
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import vm from 'vm'
import ts from 'typescript'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { rich } from '@/lib/i18n'
import { LANGUAGES, LANGUAGE_SCRIPT, makeT, pickLanguage, type Dictionary } from '@/lib/i18n/languages'

const ROOT = path.join(__dirname, '..')

/** Every t('…'), t.n(n, '…', '…') and msg('…') in the source: key → is it a plural? */
function keysInSource(): { keys: Map<string, boolean>; dynamic: string[] } {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'app', 'components', 'hooks', 'contexts', 'lib', 'types'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter(f => /\.tsx?$/.test(f) && !f.startsWith('lib/i18n/') && fs.existsSync(path.join(ROOT, f)))
  const keys = new Map<string, boolean>()
  const dynamic: string[] = []
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
    if (!src.includes('@/lib/i18n')) continue
    const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const add = (n: ts.Expression | undefined, plural = false) => {
      if (!n) return
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) keys.set(n.text, plural)
      else if (ts.isConditionalExpression(n)) { add(n.whenTrue, plural); add(n.whenFalse, plural) }
      else if (ts.isTemplateExpression(n)) dynamic.push(`${f}: ${n.getText()}`)
    }
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) {
        const name = n.expression.getText()
        if (/^(t|getT\(\)|msg)$/.test(name)) add(n.arguments[0])
        if (/^(t|getT\(\))\.n$/.test(name)) add(n.arguments[2], true)
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  return { keys, dynamic }
}

const placeholders = (s: string) => [...new Set(s.match(/\{\w+\}/g) || [])].sort()

describe('translations', async () => {
  const { keys, dynamic } = keysInSource()

  it('finds the keys, and none is built at run time (it could never be translated)', () => {
    expect(keys.size).toBeGreaterThan(1000)
    expect(dynamic).toEqual([])
  })

  for (const [code, language] of Object.entries(LANGUAGES)) {
    const dict: Dictionary = (await language.load()).default
    const missing = [...keys.keys()].filter(k => !(k in dict))
    const extra = Object.keys(dict).filter(k => !keys.has(k))

    // A draft language never fails for what another pull request added or removed
    const complete = (what: string, keys: string[]) =>
      language.draft ? keys.length && console.warn(`${code} (draft): ${keys.length} keys ${what}`) : expect(keys).toEqual([])
    it(`${code}: translates every key (lib/i18n/${code}.json)`, () => { complete('to translate', missing) })
    it(`${code}: has no key the source does not use`, () => { complete('that the source does not use', extra) })
    it(`${code}: is sorted, so two pull requests rarely touch the same line`, () => {
      const order = Object.keys(dict)
      expect(order).toEqual([...order].sort())
    })
    it(`${code}: keeps every {placeholder}, and has plural forms exactly where t.n asks for them`, () => {
      const bad: string[] = []
      for (const [key, value] of Object.entries(dict)) {
        if ((typeof value === 'object') !== keys.get(key)) { if (!language.draft) bad.push(`plural: ${key}`); continue }
        if (typeof value === 'object' && !value.other) bad.push(`no "other": ${key}`)
        for (const text of typeof value === 'object' ? Object.values(value) : [value]) {
          // The form for 1 may leave the number out
          const want = placeholders(key).filter(p => !(typeof value === 'object' && p === '{n}' && !text.includes('{n}') && text === value.one))
          if (!text.trim() || placeholders(text).join() !== want.join()) bad.push(`${key} → ${text}`)
          if (/^\s/.test(key) !== /^\s/.test(text) || /\s$/.test(key) !== /\s$/.test(text)) bad.push(`space: ${key}`)
        }
      }
      expect(bad).toEqual([])
    })
  }

  it('Spanish speaks to the person as "usted", without em dashes', async () => {
    const values = Object.values((await LANGUAGES.es.load()).default).flatMap(v => (typeof v === 'object' ? Object.values(v) : [v]))
    const tu = /(^|[^\p{L}])(tú|tu|tus|ti|contigo|te|puedes|quieres|tienes|debes|eres|estás|vos)(?!\p{L})/iu
    expect(values.filter(v => tu.test(v) || v.includes('—'))).toEqual([])
  })
})

describe('t', () => {
  const es = makeT('es', { 'Hi {name}': 'Hola, {name}', '{n} tasks': { one: '{n} tarea', other: '{n} tareas' }, 'Open||verb': 'Abrir' })
  const en = makeT('en', {})

  it('translates, fills in and counts', () => {
    expect(es('Hi {name}', { name: 'Ana' })).toBe('Hola, Ana')
    expect([0, 1, 2, 1000000].map(n => es.n(n, '{n} task', '{n} tasks'))).toEqual(['0 tareas', '1 tarea', '2 tareas', '1000000 tareas'])
    expect([0, 1, 2].map(n => en.n(n, '{n} task', '{n} tasks'))).toEqual(['0 tasks', '1 task', '2 tasks'])
  })
  it('falls back to the English text', () => {
    expect(es('Bye {name}', { name: 'Ana' })).toBe('Bye Ana')
    expect(es.n(1, '{n} dog', '{n} dogs')).toBe('1 dog')
    expect(en('Open||verb')).toBe('Open')
    expect(es('Open||verb')).toBe('Abrir')
  })
  it('shows nothing for null and booleans, as JSX does, and keeps braces that came in a value', () => {
    expect(en('a{x}b{y}c', { x: null, y: false })).toBe('abc')
    expect(es('Hi {name}', { name: '{name}' })).toBe('Hola, {name}')
  })
  it('counts in a language with one plural form', () => {
    const ja = makeT('ja', { '{n} tasks': { other: 'タスク {n} 件' } })
    expect([0, 1, 2].map(n => ja.n(n, '{n} task', '{n} tasks'))).toEqual(['タスク 0 件', 'タスク 1 件', 'タスク 2 件'])
  })
  it('leaves English dates as they were', () => {
    expect(en.locale()).toBeUndefined()
    expect(en.locale('en-US')).toBe('en-US')
    expect(es.locale('en-US')).toMatch(/^es/)
  })
  it('puts elements into a sentence', () => {
    const html = renderToStaticMarkup(createElement('p', null, rich('Press {key} now', { key: createElement('kbd', null, 'x') })))
    expect(html).toBe('<p>Press <kbd>x</kbd> now</p>')
  })
})

describe('which language', () => {
  it('follows the choice, else the browser, else English', () => {
    const pick = (saved: string | null, browser: string[]) => pickLanguage(saved, browser, ['es', 'ja'], ['es'])
    expect(pick('es', ['en-US'])).toBe('es')
    expect(pick('en', ['es-CO'])).toBe('en')
    expect(pick('auto', ['fr-FR', 'es-CO', 'en'])).toBe('es')
    expect(pick(null, ['en-US', 'es'])).toBe('en')
    expect(pick('xx', ['fr'])).toBe('en')
    // A draft (ja) only when a person picks it
    expect(pick('ja', ['en-US'])).toBe('ja')
    expect(pick('auto', ['ja-JP', 'es'])).toBe('es')
    expect(pick(null, ['ja'])).toBe('en')
  })
  it('the first script runs on its own and hides the page only for another language', () => {
    const run = (saved: string | null, languages: string[]) => {
      const attrs: string[] = []
      const html = { lang: 'en', setAttribute: (a: string) => attrs.push(a), removeAttribute: () => {} }
      vm.runInNewContext(LANGUAGE_SCRIPT, { document: { documentElement: html }, localStorage: { getItem: () => saved }, navigator: { languages }, setTimeout: () => {} })
      return [html.lang, attrs.join()]
    }
    expect(run(null, ['es-CO'])).toEqual(['es', 'data-language-wait'])
    expect(run(null, ['en-US'])).toEqual(['en', ''])
    expect(run('en', ['es'])).toEqual(['en', ''])
    const draft = Object.keys(LANGUAGES).find(code => LANGUAGES[code].draft)
    if (draft) {
      expect(run(null, [draft])).toEqual(['en', ''])
      expect(run(draft, ['en-US'])).toEqual([draft, 'data-language-wait'])
    }
  })
})

// The pass that translated the wizard turned `t.name` (a type) into `getT().name`, so a chosen agent type was never sent
it('no list lookup reads a field of the translator', () => {
  const wizard = fs.readFileSync(path.join(ROOT, 'components/AgentCreationWizard.tsx'), 'utf8')
  expect(wizard).not.toMatch(/getT\(\)\.name/)
  expect(wizard).toMatch(/typesFor\(runtime, agentTypes\)\.some\(type => type\.name === agentType\)/)
})
