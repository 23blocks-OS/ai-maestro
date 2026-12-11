'use client'

/**
 * Settings, Agent types: the built-in types and the custom types on this host (lib/agent-types.mjs). Add a type from a
 * repo, check for an update and apply it, let a type change the safety rules, or remove it.
 */
import { useCallback, useEffect, useState } from 'react'
import { Shapes, Plus, RefreshCw, Trash2, AlertTriangle, ShieldAlert } from 'lucide-react'
import type { AgentTypeInfo } from '@/services/agent-types-service'
import { useT } from '@/lib/i18n'
import { serverText } from '@/lib/server-text'

interface UpdateCheck { commit: string; latest: string; updateAvailable: boolean; changes: string[] }

const short = (sha?: string) => (sha ? sha.slice(0, 7) : '')

async function call(url: string, init?: RequestInit) {
  const r = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' } })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(d.message || d.error || `HTTP ${r.status}`)
  return d
}

/** Which AI Maestro Modules the type needs, and the ones this host lacks (its agents then run without that code) */
function ModuleNeeds({ ty }: { ty: AgentTypeInfo }) {
  const t = useT()
  const needed = Object.keys(ty.requiresModules || {})
  if (!needed.length) return null
  return ty.missingModules?.length
    ? <p className="text-xs text-amber-300">{t('Needs the module {missingModules}. Its agents run here without it (Settings, Modules).', { missingModules: ty.missingModules.join(', ') })}</p>
    : <p className="text-xs text-gray-500">{t('Uses the module {needed}.', { needed: needed.join(', ') })}</p>
}

export default function AgentTypesSection() {
  const t = useT()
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

  const builtIn = types.filter((ty) => ty.builtIn)
  const custom = types.filter((ty) => !ty.builtIn)

  return (
    <div className="p-6 max-w-4xl space-y-6">
      <div className="flex items-center gap-3">
        <Shapes className="w-6 h-6 text-blue-400" />
        <div>
          <h1 className="text-xl font-semibold text-white">{t('Agent types')}</h1>
          <p className="text-sm text-gray-400">{t('Every agent has a type. A custom type comes from a git repo with an agent-type.json, and builds on Simple, Lola, Jarvis or another custom type. Types are per host.')}</p>
        </div>
      </div>

      {error && <div className="p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-sm text-red-300">{serverText(error)}</div>}

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-gray-300">{t('Built in')}</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
          {builtIn.map((ty) => (
            <div key={ty.name} className="px-3 py-2 rounded-lg border border-gray-800 bg-gray-900">
              <p className="text-sm text-gray-100">{ty.label}</p>
              <p className="text-xs text-gray-500">{ty.description}</p>
              <ModuleNeeds ty={ty} />
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-gray-300">{t('On this host')}</h2>
        {custom.length === 0 && <p className="text-sm text-gray-500">{t('No custom types yet. Add one from its repo below.')}</p>}
        {custom.map((ty) => {
          const c = checks[ty.name]
          return (
            <div key={ty.name} className="p-4 rounded-lg border border-gray-800 bg-gray-900 space-y-3" data-testid={`agent-type-${ty.name}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm text-gray-100">{ty.label} <span className="text-gray-500">{t('({name}), built on {extends}', { name: ty.name, extends: ty.extends })}</span></p>
                  {ty.description && <p className="text-xs text-gray-400">{ty.description}</p>}
                  <p className="text-xs text-gray-500 break-all">{ty.repo ? t('{repo} at {short}', { repo: ty.repo, short: short(ty.commit) }) : t('Added by hand')}. {t.n(ty.agents ?? 0, 'Used by {n} agent.', 'Used by {n} agents.')}</p>
                  <ModuleNeeds ty={ty} />
                </div>
                <div className="flex gap-2">
                  {ty.repo && (
                    <button type="button" onClick={() => check(ty.name)} disabled={!!busy} className="flex items-center gap-1 px-2 py-1 text-xs rounded border border-gray-700 text-gray-300 hover:border-gray-500 disabled:opacity-50">
                      <RefreshCw className={`w-3 h-3 ${busy === `check:${ty.name}` ? 'animate-spin' : ''}`} />{' '}{t('Check for update')}
                    </button>
                  )}
                  {confirmRemove === ty.name ? (
                    <>
                      <button type="button" onClick={() => remove(ty.name)} disabled={!!busy} className="px-2 py-1 text-xs rounded bg-red-600 text-white disabled:opacity-50">{t('Remove {label}', { label: ty.label })}</button>
                      <button type="button" onClick={() => setConfirmRemove(null)} className="px-2 py-1 text-xs rounded border border-gray-700 text-gray-300">{t('Keep')}</button>
                    </>
                  ) : (
                    <button type="button" onClick={() => setConfirmRemove(ty.name)} disabled={!!busy} className="flex items-center gap-1 px-2 py-1 text-xs rounded border border-gray-700 text-gray-300 hover:border-red-500/50 disabled:opacity-50">
                      <Trash2 className="w-3 h-3" />{' '}{t('Remove')}
                    </button>
                  )}
                </div>
              </div>
              {confirmRemove === ty.name && (
                <p className="text-xs text-amber-300">{ty.agents ? t.n(ty.agents, 'Its {n} agent will run as {base} until you add it again.', 'Its {n} agents will run as {base} until you add it again.', { base: ty.base }) : t('No agent uses it.')}</p>
              )}
              {c && (
                <div className="text-xs space-y-1">
                  {c.updateAvailable ? (
                    <>
                      <p className="text-gray-300">{t('Newer version {short} (you have {short2}). What changed:', { short: short(c.latest), short2: short(c.commit) })}</p>
                      <ul className="list-disc pl-5 text-gray-400">{c.changes.map((line) => <li key={line} className="break-all">{line}</li>)}</ul>
                      <button type="button" onClick={() => update(ty.name, c.latest)} disabled={!!busy} className="px-2 py-1 rounded bg-blue-600 text-white disabled:opacity-50">{t('Update to {short}', { short: short(c.latest) })}</button>
                    </>
                  ) : <p className="text-gray-400">{t('Up to date at {short}.', { short: short(c.commit) })}</p>}
                </div>
              )}
              {ty.overridesSafety && (
                <label className="flex items-start gap-2 text-xs text-amber-200">
                  <input type="checkbox" checked={!!ty.allowSafety} onChange={(e) => allowSafety(ty.name, e.target.checked)} disabled={!!busy} className="mt-0.5" />
                  <span><ShieldAlert className="w-3 h-3 inline mr-1" />{t('This type asks to change the safety rules (what its agents share with people who are not verified, and who they take orders from). Allow it only if you trust its author; you are responsible for agents on this host.')}</span>
                </label>
              )}
            </div>
          )
        })}
        {problems.length > 0 && (
          <div className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-200 space-y-1">
            <p className="flex items-center gap-1"><AlertTriangle className="w-3 h-3" />{' '}{t('These types are listed but left out:')}</p>
            {problems.map((p) => <p key={p} className="break-all">{p}</p>)}
          </div>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-gray-300">{t('Add a type')}</h2>
        <div className="flex flex-col md:flex-row gap-2">
          <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="https://github.com/acme/acme-voice-type.git or git@github.com:acme/acme-voice-type.git" className="flex-1 min-w-0 px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-sm text-gray-100 placeholder-gray-500" />
          <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder={t('Branch, tag or commit (optional)')} className="md:w-56 px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-sm text-gray-100 placeholder-gray-500" />
          <button type="button" onClick={add} disabled={!repo.trim() || !!busy} className="flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-blue-600 text-sm text-white disabled:opacity-50">
            <Plus className="w-4 h-4" /> {busy === 'add' ? t('Adding…') : t('Add type')}
          </button>
        </div>
        <p className="text-xs text-gray-500">{t("The repo is cloned on this host and kept at that commit until you update it. A private repo works when this host's git can already read it. Nothing in the repo runs on this host; skills it lists are copied into the folders of its agents.")}</p>
      </section>
    </div>
  )
}
