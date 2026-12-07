'use client'

/**
 * Settings, Agent types: the built-in types and the custom types on this host (lib/agent-types.mjs). Add a type from a
 * repo, check for an update and apply it, let a type change the safety rules, or remove it.
 */
import { useCallback, useEffect, useState } from 'react'
import { Shapes, Plus, RefreshCw, Trash2, AlertTriangle, ShieldAlert } from 'lucide-react'
import type { AgentTypeInfo } from '@/services/agent-types-service'

interface UpdateCheck { commit: string; latest: string; updateAvailable: boolean; changes: string[] }

const short = (sha?: string) => (sha ? sha.slice(0, 7) : '')

async function call(url: string, init?: RequestInit) {
  const r = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' } })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(d.message || d.error || `HTTP ${r.status}`)
  return d
}

/** Which AI Maestro Modules the type needs, and the ones this host lacks (its agents then run without that code) */
function ModuleNeeds({ t }: { t: AgentTypeInfo }) {
  const needed = Object.keys(t.requiresModules || {})
  if (!needed.length) return null
  return t.missingModules?.length
    ? <p className="text-xs text-amber-300">Needs the module {t.missingModules.join(', ')}. Its agents run here without it (Settings, Modules).</p>
    : <p className="text-xs text-gray-500">Uses the module {needed.join(', ')}.</p>
}

export default function AgentTypesSection() {
  const [types, setTypes] = useState<AgentTypeInfo[]>([])
  const [problems, setProblems] = useState<string[]>([])
  const [repo, setRepo] = useState('')
  const [ref, setRef] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [checks, setChecks] = useState<Record<string, UpdateCheck>>({})
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const d = await call('/api/agent-types')
      setTypes(d.types || [])
      setProblems(d.problems || [])
    } catch (e) { setError((e as Error).message) }
  }, [])
  useEffect(() => { void load() }, [load])

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key); setError(null)
    try { await fn() } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }

  const add = () => run('add', async () => {
    await call('/api/agent-types', { method: 'POST', body: JSON.stringify({ repo: repo.trim(), ...(ref.trim() ? { ref: ref.trim() } : {}) }) })
    setRepo(''); setRef('')
    await load()
  })
  const check = (name: string) => run(`check:${name}`, async () => {
    const d = await call(`/api/agent-types/${encodeURIComponent(name)}/update`)
    setChecks((c) => ({ ...c, [name]: d }))
  })
  const update = (name: string, commit: string) => run(`update:${name}`, async () => {
    await call(`/api/agent-types/${encodeURIComponent(name)}`, { method: 'PATCH', body: JSON.stringify({ commit }) })
    setChecks((c) => { const { [name]: _done, ...rest } = c; return rest })
    await load()
  })
  const allowSafety = (name: string, allow: boolean) => run(`safety:${name}`, async () => {
    await call(`/api/agent-types/${encodeURIComponent(name)}`, { method: 'PATCH', body: JSON.stringify({ allowSafety: allow }) })
    await load()
  })
  const remove = (name: string) => run(`remove:${name}`, async () => {
    await call(`/api/agent-types/${encodeURIComponent(name)}`, { method: 'DELETE' })
    setConfirmRemove(null)
    await load()
  })

  const builtIn = types.filter((t) => t.builtIn)
  const custom = types.filter((t) => !t.builtIn)

  return (
    <div className="p-6 max-w-4xl space-y-6">
      <div className="flex items-center gap-3">
        <Shapes className="w-6 h-6 text-blue-400" />
        <div>
          <h1 className="text-xl font-semibold text-white">Agent types</h1>
          <p className="text-sm text-gray-400">Every agent has a type. A custom type comes from a git repo with an agent-type.json, and builds on Simple, Lola, Jarvis or another custom type. Types are per host.</p>
        </div>
      </div>

      {error && <div className="p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-sm text-red-300">{error}</div>}

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-gray-300">Built in</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
          {builtIn.map((t) => (
            <div key={t.name} className="px-3 py-2 rounded-lg border border-gray-800 bg-gray-900">
              <p className="text-sm text-gray-100">{t.label}</p>
              <p className="text-xs text-gray-500">{t.description}</p>
              <ModuleNeeds t={t} />
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-gray-300">On this host</h2>
        {custom.length === 0 && <p className="text-sm text-gray-500">No custom types yet. Add one from its repo below.</p>}
        {custom.map((t) => {
          const c = checks[t.name]
          return (
            <div key={t.name} className="p-4 rounded-lg border border-gray-800 bg-gray-900 space-y-3" data-testid={`agent-type-${t.name}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm text-gray-100">{t.label} <span className="text-gray-500">({t.name}), built on {t.extends}</span></p>
                  {t.description && <p className="text-xs text-gray-400">{t.description}</p>}
                  <p className="text-xs text-gray-500 break-all">{t.repo ? `${t.repo} at ${short(t.commit)}` : 'Added by hand'}. Used by {t.agents ?? 0} agent{t.agents === 1 ? '' : 's'}.</p>
                  <ModuleNeeds t={t} />
                </div>
                <div className="flex gap-2">
                  {t.repo && (
                    <button type="button" onClick={() => check(t.name)} disabled={!!busy} className="flex items-center gap-1 px-2 py-1 text-xs rounded border border-gray-700 text-gray-300 hover:border-gray-500 disabled:opacity-50">
                      <RefreshCw className={`w-3 h-3 ${busy === `check:${t.name}` ? 'animate-spin' : ''}`} /> Check for update
                    </button>
                  )}
                  {confirmRemove === t.name ? (
                    <>
                      <button type="button" onClick={() => remove(t.name)} disabled={!!busy} className="px-2 py-1 text-xs rounded bg-red-600 text-white disabled:opacity-50">Remove {t.label}</button>
                      <button type="button" onClick={() => setConfirmRemove(null)} className="px-2 py-1 text-xs rounded border border-gray-700 text-gray-300">Keep</button>
                    </>
                  ) : (
                    <button type="button" onClick={() => setConfirmRemove(t.name)} disabled={!!busy} className="flex items-center gap-1 px-2 py-1 text-xs rounded border border-gray-700 text-gray-300 hover:border-red-500/50 disabled:opacity-50">
                      <Trash2 className="w-3 h-3" /> Remove
                    </button>
                  )}
                </div>
              </div>
              {confirmRemove === t.name && (
                <p className="text-xs text-amber-300">{t.agents ? `Its ${t.agents} agent${t.agents === 1 ? '' : 's'} will run as ${t.base} until you add it again.` : 'No agent uses it.'}</p>
              )}
              {c && (
                <div className="text-xs space-y-1">
                  {c.updateAvailable ? (
                    <>
                      <p className="text-gray-300">Newer version {short(c.latest)} (you have {short(c.commit)}). What changed:</p>
                      <ul className="list-disc pl-5 text-gray-400">{c.changes.map((line) => <li key={line} className="break-all">{line}</li>)}</ul>
                      <button type="button" onClick={() => update(t.name, c.latest)} disabled={!!busy} className="px-2 py-1 rounded bg-blue-600 text-white disabled:opacity-50">Update to {short(c.latest)}</button>
                    </>
                  ) : <p className="text-gray-400">Up to date at {short(c.commit)}.</p>}
                </div>
              )}
              {t.overridesSafety && (
                <label className="flex items-start gap-2 text-xs text-amber-200">
                  <input type="checkbox" checked={!!t.allowSafety} onChange={(e) => allowSafety(t.name, e.target.checked)} disabled={!!busy} className="mt-0.5" />
                  <span><ShieldAlert className="w-3 h-3 inline mr-1" />This type asks to change the safety rules (what its agents share with people who are not verified, and who they take orders from). Allow it only if you trust its author; you are responsible for agents on this host.</span>
                </label>
              )}
            </div>
          )
        })}
        {problems.length > 0 && (
          <div className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-200 space-y-1">
            <p className="flex items-center gap-1"><AlertTriangle className="w-3 h-3" /> These types are listed but left out:</p>
            {problems.map((p) => <p key={p} className="break-all">{p}</p>)}
          </div>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-gray-300">Add a type</h2>
        <div className="flex flex-col md:flex-row gap-2">
          <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="https://github.com/acme/acme-voice-type.git or git@github.com:acme/acme-voice-type.git" className="flex-1 min-w-0 px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-sm text-gray-100 placeholder-gray-500" />
          <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Branch, tag or commit (optional)" className="md:w-56 px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-sm text-gray-100 placeholder-gray-500" />
          <button type="button" onClick={add} disabled={!repo.trim() || !!busy} className="flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-blue-600 text-sm text-white disabled:opacity-50">
            <Plus className="w-4 h-4" /> {busy === 'add' ? 'Adding…' : 'Add type'}
          </button>
        </div>
        <p className="text-xs text-gray-500">The repo is cloned on this host and kept at that commit until you update it. A private repo works when this host&apos;s git can already read it. Nothing in the repo runs on this host; skills it lists are copied into the folders of its agents.</p>
      </section>
    </div>
  )
}
