'use client'

/**
 * Settings, Modules (F134, docs/SPEC-MODULES.md): the AI Maestro Modules on this host, loaded or not and why, what each
 * provides and needs. Add one from its repo; it loads at the next restart of AI Maestro.
 */
import { useCallback, useEffect, useState } from 'react'
import { Puzzle, Plus, CheckCircle2, XCircle } from 'lucide-react'

interface ModuleInfo {
  name: string; label: string; version: string | null; description: string
  loaded: boolean; error: string | null; note: string | null; legacy: boolean; commit: string | null
  requires: { hostApi?: number; modules?: Record<string, number>; secrets?: string[] }
  optional: { modules?: Record<string, number>; secrets?: string[] }
  provides: Record<string, unknown>
}

async function call(url: string, init?: RequestInit) {
  const r = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' } })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(d.message || d.error || `HTTP ${r.status}`)
  return d
}

const list = (v: unknown) => Array.isArray(v) ? v.join(', ') : v === true ? 'yes' : ''

export default function ModulesSection() {
  const [modules, setModules] = useState<ModuleInfo[]>([])
  const [repo, setRepo] = useState('')
  const [ref, setRef] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null)

  const load = useCallback(async () => {
    try { setModules((await call('/api/modules')).modules || []) } catch (e) { setError((e as Error).message) }
  }, [])
  useEffect(() => { void load() }, [load])

  const add = async () => {
    setBusy(true); setError(null); setAdded(null)
    try {
      const d = await call('/api/modules', { method: 'POST', body: JSON.stringify({ repo: repo.trim(), ...(ref.trim() ? { ref: ref.trim() } : {}) }) })
      setAdded(`${d.name} ${d.version} added at ${String(d.commit).slice(0, 7)}. Restart AI Maestro to load it.`)
      setRepo(''); setRef('')
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="p-6 max-w-4xl space-y-6">
      <div className="flex items-center gap-3">
        <Puzzle className="w-6 h-6 text-blue-400" />
        <div>
          <h1 className="text-xl font-semibold text-white">Modules</h1>
          <p className="text-sm text-gray-400">Modules add features to AI Maestro: meetings, the Jarvis cerebellum, company brains, and your own. Each is a folder in ~/.aimaestro/modules with an aimaestro-module.json. They run inside AI Maestro: add only modules you trust.</p>
        </div>
      </div>

      {error && <div className="p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-sm text-red-300">{error}</div>}
      {added && <div className="p-3 rounded-lg border border-green-500/30 bg-green-500/10 text-sm text-green-300">{added}</div>}

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-gray-300">On this host</h2>
        {modules.length === 0 && <p className="text-sm text-gray-500">No modules here.</p>}
        {modules.map((m) => (
          <div key={m.name} className="p-4 rounded-lg border border-gray-800 bg-gray-900 space-y-2" data-testid={`module-${m.name}`}>
            <div className="flex items-start gap-2">
              {m.loaded ? <CheckCircle2 className="w-4 h-4 mt-0.5 text-green-400 flex-shrink-0" aria-label="loaded" /> : <XCircle className="w-4 h-4 mt-0.5 text-red-400 flex-shrink-0" aria-label="not loaded" />}
              <div className="min-w-0">
                <p className="text-sm text-gray-100">{m.label} <span className="text-gray-500">({m.name}{m.version ? ` ${m.version}` : ''}{m.commit ? ` at ${m.commit.slice(0, 7)}` : ''})</span></p>
                {m.description && <p className="text-xs text-gray-400">{m.description}</p>}
                {m.error && <p className="text-xs text-red-300">Not loaded: {m.error}</p>}
                {m.note && <p className="text-xs text-gray-400">Loaded {m.note}</p>}
                {m.legacy && <p className="text-xs text-amber-300">Loaded the old way (no aimaestro-module.json yet): update this module.</p>}
              </div>
            </div>
            <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-xs">
              {Object.entries(m.provides).filter(([, v]) => list(v)).map(([k, v]) => (
                <div key={k} className="contents"><dt className="text-gray-500">Provides {k}</dt><dd className="text-gray-300 break-all">{list(v)}</dd></div>
              ))}
              {!!Object.keys(m.requires.modules || {}).length && <><dt className="text-gray-500">Needs modules</dt><dd className="text-gray-300">{Object.keys(m.requires.modules || {}).join(', ')}</dd></>}
              {!!Object.keys(m.optional.modules || {}).length && <><dt className="text-gray-500">Uses if present</dt><dd className="text-gray-300">{Object.keys(m.optional.modules || {}).join(', ')}</dd></>}
              {!!m.requires.secrets?.length && <><dt className="text-gray-500">Reads secrets</dt><dd className="text-gray-300 break-all">{[...m.requires.secrets, ...(m.optional.secrets || [])].join(', ')}</dd></>}
            </dl>
          </div>
        ))}
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-gray-300">Add a module</h2>
        <p className="text-xs text-gray-500">From a git repo with aimaestro-module.json at its root. It is pinned to the commit it was added at, its packages are installed without install scripts, and it loads when AI Maestro restarts.</p>
        <div className="flex flex-wrap gap-2">
          <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="https://github.com/acme/acme-module" aria-label="Module repo" className="flex-1 min-w-[16rem] px-3 py-1.5 text-sm rounded bg-gray-950 border border-gray-700 text-gray-100" />
          <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="branch, tag or commit (optional)" aria-label="Ref" className="w-56 px-3 py-1.5 text-sm rounded bg-gray-950 border border-gray-700 text-gray-100" />
          <button type="button" onClick={add} disabled={busy || !repo.trim()} className="flex items-center gap-1 px-3 py-1.5 text-sm rounded bg-blue-600 text-white disabled:opacity-50">
            <Plus className="w-4 h-4" /> {busy ? 'Adding…' : 'Add'}
          </button>
        </div>
      </section>
    </div>
  )
}
