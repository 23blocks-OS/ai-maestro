'use client'

/**
 * Settings, Modules (F134, docs/SPEC-MODULES.md): the AI Maestro Modules on this host, loaded or not and why, what each
 * provides and needs. Add one from its repo, check it for an update, or remove it; each takes effect at the next restart.
 */
import { useCallback, useEffect, useState } from 'react'
import { Puzzle, Plus, CheckCircle2, XCircle, RefreshCw, Trash2, SlidersHorizontal } from 'lucide-react'
import { useT, rich } from '@/lib/i18n'
import { serverText } from '@/lib/server-text'

interface ModuleInfo {
  name: string; label: string; version: string | null; description: string; license: string | null
  loaded: boolean; error: string | null; note: string | null; commit: string | null
  requires: { hostApi?: number; modules?: Record<string, number>; secrets?: string[] }
  optional: { modules?: Record<string, number>; secrets?: string[] }
  provides: Record<string, unknown>
  /** Installed from a signed package (docs/SPEC-MODULES.md section 11), not a repo */
  package?: { version: string; publisher: string; installedAt: string } | null
}

async function call(url: string, init?: RequestInit) {
  const r = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' } })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(d.message || d.error || `HTTP ${r.status}`)
  return d
}

interface UpdateCheck { commit: string; latest: string; updateAvailable: boolean; changes: string[]; follows: string | null }

const short = (c?: string | null) => (c || '').slice(0, 7)
const list = (v: unknown) => Array.isArray(v) ? v.join(', ') : v === true ? 'yes' : ''

export default function ModulesSection() {
  const t = useT()
  const [modules, setModules] = useState<ModuleInfo[]>([])
  const [repo, setRepo] = useState('')
  const [ref, setRef] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null)
  const [checks, setChecks] = useState<Record<string, UpdateCheck>>({})
  const [working, setWorking] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
  const [panel, setPanel] = useState<string | null>(null)
  const [pkgUrl, setPkgUrl] = useState('')

  const load = useCallback(async () => {
    try { setModules((await call('/api/modules')).modules || []) } catch (e) { setError((e as Error).message) }
  }, [])
  useEffect(() => { void load() }, [load])

  const add = async () => {
    setBusy(true); setError(null); setAdded(null)
    try {
      const d = await call('/api/modules', { method: 'POST', body: JSON.stringify({ repo: repo.trim(), ...(ref.trim() ? { ref: ref.trim() } : {}) }) })
      setAdded(t('{name} {version} added at {commit}. Restart AI Maestro to load it.', { name: d.name, version: d.version, commit: String(d.commit).slice(0, 7) }))
      setRepo(''); setRef('')
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  // A signed package: the file itself, or an https link to it (docs/SPEC-MODULES.md section 11)
  const addPackage = async (file: File | null) => {
    if (!file && !pkgUrl.trim()) return
    setBusy(true); setError(null); setAdded(null)
    try {
      const r = file
        ? await fetch('/api/modules/package', { method: 'POST', headers: { 'Content-Type': 'application/gzip' }, body: file })
        : await fetch('/api/modules/package', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: pkgUrl.trim() }) })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(d.message || d.error || t('HTTP {status}', { status: r.status }))
      setAdded(t(d.updated ? '{name} {version} updated, signed by {publisher}. Restart AI Maestro to load it.' : '{name} {version} added, signed by {publisher}. Restart AI Maestro to load it.', { name: d.name, version: d.version, publisher: d.publisher?.name || d.publisher?.id }))
      setPkgUrl('')
      await load()
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  const act = async (key: string, fn: () => Promise<void>) => {
    setWorking(key); setError(null); setAdded(null)
    try { await fn() } catch (e) { setError((e as Error).message) } finally { setWorking(null) }
  }
  const at = (name: string) => `/api/modules/${encodeURIComponent(name)}`
  const check = (name: string) => act(`check:${name}`, async () => {
    const d = await call(`${at(name)}/update`)
    setChecks((c) => ({ ...c, [name]: d }))
  })
  const update = (name: string, commit: string) => act(`update:${name}`, async () => {
    const d = await call(at(name), { method: 'PATCH', body: JSON.stringify({ commit }) })
    setChecks((c) => { const { [name]: _done, ...rest } = c; return rest })
    setAdded(t('{name} moved to {short} (version {version}). Restart AI Maestro to load it.', { name, short: short(d.commit), version: d.version }))
    await load()
  })
  const remove = (name: string) => act(`remove:${name}`, async () => {
    await call(at(name), { method: 'DELETE' })
    setConfirmRemove(null)
    setAdded(t('{name} removed. It stops when AI Maestro restarts.', { name }))
    await load()
  })

  return (
    <div className="p-6 max-w-4xl space-y-6">
      <div className="flex items-center gap-3">
        <Puzzle className="w-6 h-6 text-blue-400" />
        <div>
          <h1 className="text-xl font-semibold text-white">{t('Modules')}</h1>
          <p className="text-sm text-gray-400">{t('Modules add features to AI Maestro: meetings, the Jarvis cerebellum, company brains, and your own. Each is a folder in ~/.aimaestro/modules with an aimaestro-module.json. They run inside AI Maestro: add only modules you trust.')}</p>
        </div>
      </div>

      {error && <div className="p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-sm text-red-300">{serverText(error)}</div>}
      {added && <div className="p-3 rounded-lg border border-green-500/30 bg-green-500/10 text-sm text-green-300">{added}</div>}

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-gray-300">{t('On this host')}</h2>
        {modules.length === 0 && <p className="text-sm text-gray-500">{t('No modules here.')}</p>}
        {modules.map((m) => {
          const c = checks[m.name]
          return (
          <div key={m.name} className="p-4 rounded-lg border border-gray-800 bg-gray-900 space-y-2" data-testid={`module-${m.name}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              {m.loaded ? <CheckCircle2 className="w-4 h-4 mt-0.5 text-green-400 flex-shrink-0" aria-label={t('loaded')} /> : <XCircle className="w-4 h-4 mt-0.5 text-red-400 flex-shrink-0" aria-label={t('not loaded')} />}
              <div className="min-w-0">
                <p className="text-sm text-gray-100">{m.label} <span className="text-gray-500">({m.name}{m.version ? ` ${m.version}` : ''}{m.commit ? ` ${t('at {commit}', { commit: m.commit.slice(0, 7) })}` : ''})</span></p>
                {m.description && <p className="text-xs text-gray-400">{m.description}</p>}
                {m.license && <p className="text-xs text-gray-500">{t('Licence: {license}', { license: m.license })}</p>}
                {m.package && <p className="text-xs text-gray-500">{t('From a package signed by {publisher} (version {version}). A newer package updates it.', { publisher: m.package.publisher, version: m.package.version })}</p>}
                {m.error && <p className="text-xs text-red-300">{t('Not loaded: {error}', { error: serverText(m.error) })}</p>}
                {m.note && <p className="text-xs text-gray-400">{t('Loaded {note}', { note: m.note })}</p>}
              </div>
            </div>
            <div className="flex gap-2">
              {m.loaded && typeof m.provides.settings === 'string' && (
                <button type="button" onClick={() => setPanel(panel === m.name ? null : m.name)} aria-expanded={panel === m.name} className="flex items-center gap-1 px-2 py-1 text-xs rounded border border-gray-700 text-gray-300 hover:border-gray-500">
                  <SlidersHorizontal className="w-3 h-3" />{' '}{t('Settings')}
                </button>
              )}
              {m.commit && (
                <button type="button" onClick={() => check(m.name)} disabled={!!working} className="flex items-center gap-1 px-2 py-1 text-xs rounded border border-gray-700 text-gray-300 hover:border-gray-500 disabled:opacity-50">
                  <RefreshCw className={`w-3 h-3 ${working === `check:${m.name}` ? 'animate-spin' : ''}`} />{' '}{t('Check for update')}
                </button>
              )}
              {confirmRemove === m.name ? (
                <>
                  <button type="button" onClick={() => remove(m.name)} disabled={!!working} className="px-2 py-1 text-xs rounded bg-red-600 text-white disabled:opacity-50">{t('Remove {label}', { label: m.label })}</button>
                  <button type="button" onClick={() => setConfirmRemove(null)} className="px-2 py-1 text-xs rounded border border-gray-700 text-gray-300">{t('Keep')}</button>
                </>
              ) : (
                <button type="button" onClick={() => setConfirmRemove(m.name)} disabled={!!working} className="flex items-center gap-1 px-2 py-1 text-xs rounded border border-gray-700 text-gray-300 hover:border-red-500/50 disabled:opacity-50">
                  <Trash2 className="w-3 h-3" />{' '}{t('Remove')}
                </button>
              )}
            </div>
            </div>
            {panel === m.name && typeof m.provides.settings === 'string' && (
              // The module's own page (docs/SPEC-MODULES.md, the settings point): it keeps its own UI code and versions
              <iframe src={`${m.provides.settings}?theme=dark`} title={t('{label} settings', { label: m.label })} className="w-full h-[32rem] rounded border border-gray-800 bg-gray-950" />
            )}
            {confirmRemove === m.name && <p className="text-xs text-amber-300">{t('This deletes ~/.aimaestro/modules/{name}, with what the module keeps there. Modules that need it stop loading.', { name: m.name })}</p>}
            {c && (
              <div className="text-xs space-y-1">
                {c.updateAvailable ? (
                  <>
                    <p className="text-gray-300">{t('Newer version {short} (you have {short2}). What changed:', { short: short(c.latest), short2: short(c.commit) })}</p>
                    <ul className="list-disc pl-5 text-gray-400">{c.changes.map((line) => <li key={line} className="break-all">{line}</li>)}</ul>
                    {c.follows && <p className="text-gray-500">{t('This module follows {follows}: updating AI Maestro (update-aimaestro.sh) also brings it up to date.', { follows: c.follows })}</p>}
                    <button type="button" onClick={() => update(m.name, c.latest)} disabled={!!working} className="px-2 py-1 rounded bg-blue-600 text-white disabled:opacity-50">{t('Update to {short}', { short: short(c.latest) })}</button>
                  </>
                ) : <p className="text-gray-400">{t('Up to date at {short}.', { short: short(c.commit) })}</p>}
              </div>
            )}
            <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-xs">
              {Object.entries(m.provides).filter(([k, v]) => k !== 'settings' && list(v)).map(([k, v]) => (
                <div key={k} className="contents"><dt className="text-gray-500">{t('Provides {k}', { k })}</dt><dd className="text-gray-300 break-all">{list(v)}</dd></div>
              ))}
              {!!Object.keys(m.requires.modules || {}).length && <><dt className="text-gray-500">{t('Needs modules')}</dt><dd className="text-gray-300">{Object.keys(m.requires.modules || {}).join(', ')}</dd></>}
              {!!Object.keys(m.optional.modules || {}).length && <><dt className="text-gray-500">{t('Uses if present')}</dt><dd className="text-gray-300">{Object.keys(m.optional.modules || {}).join(', ')}</dd></>}
              {!!(m.requires.secrets?.length || m.optional.secrets?.length) && <><dt className="text-gray-500">{t('Reads secrets')}</dt><dd className="text-gray-300 break-all">{[...(m.requires.secrets || []), ...(m.optional.secrets || [])].join(', ')}</dd></>}
            </dl>
          </div>
          )
        })}
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-gray-300">{t('Add a module')}</h2>
        <p className="text-xs text-gray-500">{rich(t('The public list of modules: {a} (listed is not a security review). From a git repo with aimaestro-module.json at its root. It is pinned to the commit it was added at (updating AI Maestro does not move it; Check for update does), its packages are installed without install scripts, and it loads when AI Maestro restarts.'), { a: <a href="https://github.com/23blocks-OS/aimaestro-modules" target="_blank" rel="noreferrer" className="text-blue-400 hover:underline">23blocks-OS/aimaestro-modules</a> })}</p>
        <div className="flex flex-wrap gap-2">
          <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="https://github.com/acme/acme-module" aria-label={t('Module repo')} className="flex-1 min-w-[16rem] px-3 py-1.5 text-sm rounded bg-gray-950 border border-gray-700 text-gray-100" />
          <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder={t('branch, tag or commit (optional)')} aria-label={t('Ref')} className="w-56 px-3 py-1.5 text-sm rounded bg-gray-950 border border-gray-700 text-gray-100" />
          <button type="button" onClick={add} disabled={busy || !repo.trim()} className="flex items-center gap-1 px-3 py-1.5 text-sm rounded bg-blue-600 text-white disabled:opacity-50">
            <Plus className="w-4 h-4" /> {busy ? t('Adding…') : t('Add')}
          </button>
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-gray-300">{t('Add from a package')}</h2>
        <p className="text-xs text-gray-500">{rich(t("A signed {code} file from the module's publisher, for modules you get without their repo (commercial modules). AI Maestro checks the publisher's signature and every file before it installs anything; a newer package of the same module updates it. It loads when AI Maestro restarts."), { code: <code>.aimaestro-module.tgz</code> })}</p>
        <div className="flex flex-wrap gap-2 items-center">
          <label className={`flex items-center gap-1 px-3 py-1.5 text-sm rounded bg-blue-600 text-white cursor-pointer ${busy ? 'opacity-50 pointer-events-none' : ''}`}>
            <Plus className="w-4 h-4" />{' '}{t('Choose package file')}
            <input type="file" accept=".tgz,application/gzip" className="hidden" aria-label={t('Module package file')} onChange={(e) => { const f = e.target.files?.[0] || null; e.target.value = ''; if (f) void addPackage(f) }} />
          </label>
          <span className="text-xs text-gray-500">{t('or')}</span>
          <input value={pkgUrl} onChange={(e) => setPkgUrl(e.target.value)} placeholder={t('https://… link to the package')} aria-label={t('Module package link')} className="flex-1 min-w-[16rem] px-3 py-1.5 text-sm rounded bg-gray-950 border border-gray-700 text-gray-100" />
          <button type="button" onClick={() => addPackage(null)} disabled={busy || !pkgUrl.trim()} className="px-3 py-1.5 text-sm rounded border border-gray-700 text-gray-200 disabled:opacity-50">{busy ? t('Installing…') : t('Install from link')}</button>
        </div>
      </section>
    </div>
  )
}
