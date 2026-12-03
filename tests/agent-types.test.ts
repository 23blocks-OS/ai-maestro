import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { installedTypes, installedBases, manifestProblems, typeConfigFor, typeList, typesFile } from '@/lib/agent-types.mjs'
import { containerTypeProblem, typeFields, typeProblem } from '@/lib/agent-brain.mjs'

let home: string
const warnings: string[] = []
const warn = (m: string) => warnings.push(m)

/** A type folder with its manifest and files */
function typeDir(name: string, manifest: object, files: Record<string, string> = {}) {
  const dir = path.join(home, 'types', name)
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text) }
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'agent-type.json'), JSON.stringify(manifest))
  return dir
}
function list(entries: object[]) {
  fs.mkdirSync(path.dirname(typesFile(home)), { recursive: true })
  fs.writeFileSync(typesFile(home), JSON.stringify(entries))
}
const acmeVoice = (extra = {}) => ({ agentType: 1, name: 'acme-voice', label: 'Acme Voice', description: 'A calm voice', extends: 'jarvis', prompts: { talk: 'prompts/talk.md' }, startPhrases: { look: 'Peeking.' }, ...extra })

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-types-'))
  warnings.length = 0
})

describe('custom agent types', () => {
  it('has none when the host lists none', () => {
    expect(installedTypes(home, warn)).toEqual({})
    expect(typeList({}).map((t: any) => t.name)).toEqual(['simple', 'lola', 'jarvis'])
  })

  it('reads an installed type, its base and its config', () => {
    const dir = typeDir('acme-voice', acmeVoice({ model: 'claude-haiku-5-5' }), { 'prompts/talk.md': 'How to talk:\n- Hum.\n' })
    list([{ name: 'acme-voice', dir }])
    const types = installedTypes(home, warn)
    expect(types['acme-voice']).toMatchObject({ name: 'acme-voice', label: 'Acme Voice', base: 'jarvis', chain: ['acme-voice'], allowSafety: false })
    expect(installedBases(types)).toEqual({ 'acme-voice': 'jarvis' })
    expect(typeList(types).at(-1)).toMatchObject({ name: 'acme-voice', base: 'jarvis', builtIn: false })
    expect(typeConfigFor({ type: 'jarvis', customType: 'acme-voice' }, types)).toEqual({ parts: { talk: 'How to talk:\n- Hum.\n' }, startPhrases: { look: 'Peeking.' }, model: 'claude-haiku-5-5', allowSafety: false })
    // A built-in agent, or one whose stored base no longer matches, gets no custom config
    expect(typeConfigFor({ type: 'jarvis' }, types)).toBeUndefined()
    expect(typeConfigFor({ type: 'lola', customType: 'acme-voice' }, types)).toBeUndefined()
    expect(typeConfigFor({ type: 'jarvis', customType: 'missing' }, types)).toBeUndefined()
  })

  it('builds on another custom type, the closer type winning', () => {
    const voiceDir = typeDir('acme-voice', acmeVoice({ prompts: { talk: 'prompts/talk.md', whose: 'prompts/whose.md' } }), { 'prompts/talk.md': 'voice talk', 'prompts/whose.md': 'voice whose' })
    const miniDir = typeDir('mini-voice', { agentType: 1, name: 'mini-voice', extends: 'acme-voice', prompts: { talk: 'talk.md' }, startPhrases: { listen: 'Ears on.' } }, { 'talk.md': 'mini talk' })
    list([{ name: 'acme-voice', dir: voiceDir }, { name: 'mini-voice', dir: miniDir }])
    const types = installedTypes(home, warn)
    expect(types['mini-voice']).toMatchObject({ base: 'jarvis', chain: ['mini-voice', 'acme-voice'] })
    expect(typeConfigFor({ type: 'jarvis', customType: 'mini-voice' }, types)).toMatchObject({ parts: { talk: 'mini talk', whose: 'voice whose' }, startPhrases: { look: 'Peeking.', listen: 'Ears on.' } })
  })

  it('leaves out broken types: bad manifest, files outside the folder, loops, a name mismatch', () => {
    const outside = path.join(home, 'secret.txt'); fs.writeFileSync(outside, 'x')
    const escape = typeDir('escape', acmeVoice({ name: 'escape', prompts: { talk: '../../secret.txt' } }))
    const link = typeDir('link', acmeVoice({ name: 'link', prompts: { talk: 'p.md' } }))
    fs.symlinkSync(outside, path.join(link, 'p.md'))
    const a = typeDir('loop-a', { agentType: 1, name: 'loop-a', extends: 'loop-b' })
    const b = typeDir('loop-b', { agentType: 1, name: 'loop-b', extends: 'loop-a' })
    const builtin = typeDir('jarvis2', { agentType: 1, name: 'jarvis', extends: 'simple' })
    const renamed = typeDir('renamed', acmeVoice())
    list([{ name: 'escape', dir: escape }, { name: 'link', dir: link }, { name: 'loop-a', dir: a }, { name: 'loop-b', dir: b }, { name: 'jarvis', dir: builtin }, { name: 'other', dir: renamed }, { name: 'gone', dir: path.join(home, 'nope') }])
    expect(installedTypes(home, warn)).toEqual({})
    expect(warnings.length).toBe(7)
    expect(manifestProblems({ agentType: 2, name: 'X', extends: '' }, home)).toHaveLength(3)
  })

  it('allows safety parts only when the type asks and the operator agreed', () => {
    const dir = typeDir('kiosk', acmeVoice({ name: 'kiosk', overridesSafety: true }), { 'prompts/talk.md': 't' })
    list([{ name: 'kiosk', dir }])
    expect(installedTypes(home, warn).kiosk.allowSafety).toBe(false)
    list([{ name: 'kiosk', dir, allowSafety: true }])
    expect(installedTypes(home, warn).kiosk.allowSafety).toBe(true)
    const plain = typeDir('plain', acmeVoice({ name: 'plain' }), { 'prompts/talk.md': 't' })
    list([{ name: 'plain', dir: plain, allowSafety: true }])
    expect(installedTypes(home, warn).plain.allowSafety).toBe(false)
  })

  it('stores a custom type as its base plus customType, and checks it like a built-in', () => {
    const installed = { 'acme-voice': 'jarvis', notes: 'lola' }
    expect(typeFields('acme-voice', undefined, installed)).toEqual({ type: 'jarvis', customType: 'acme-voice', brain: { cerebellum: 'when-used' } })
    expect(typeFields('acme-voice', { cerebellum: 'always' }, installed)).toEqual({ type: 'jarvis', customType: 'acme-voice', brain: { cerebellum: 'always' } })
    expect(typeFields('notes', undefined, installed)).toEqual({ type: 'lola', customType: 'notes' })
    expect(typeFields('acme-voice', undefined, {})).toEqual({})
    expect(typeProblem('acme-voice', { cerebellum: 'always' }, installed)).toBeNull()
    expect(typeProblem('notes', { cerebellum: 'always' }, installed)).toMatch(/Jarvis type/)
    expect(typeProblem('acme-voice', undefined, {})).toMatch(/simple, lola, jarvis$/)
    expect(typeProblem('nope', undefined, installed)).toMatch(/simple, lola, jarvis, acme-voice, notes/)
    expect(containerTypeProblem('acme-voice', installed)).toMatch(/terminal session/)
    expect(containerTypeProblem('notes', installed)).toBeNull()
  })
})

describe('adding a type from a repo', () => {
  const sh = (cmd: string, cwd: string) => require('child_process').execFileSync('sh', ['-c', cmd], { cwd, stdio: 'pipe' }).toString().trim()
  function repo(manifest: object, files: Record<string, string> = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-type-repo-'))
    fs.writeFileSync(path.join(dir, 'agent-type.json'), JSON.stringify(manifest))
    for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t) }
    sh('git init -q -b main && git add -A && git -c user.email=t@example.com -c user.name=t commit -qm one', dir)
    return dir
  }
  const commitAll = (dir: string, msg: string) => sh(`git add -A && git -c user.email=t@example.com -c user.name=t commit -qm "${msg}" && git rev-parse HEAD`, dir)

  it('clones, checks, pins, updates on request, and removes', async () => {
    const { addTypeFromRepo, checkTypeUpdate, updateTypeTo, setTypeAllowSafety, removeType } = await import('@/lib/agent-types.mjs')
    const src = repo(acmeVoice(), { 'prompts/talk.md': 'v1' })
    const url = `file://${src}`
    const entry = await addTypeFromRepo({ repo: url }, home, { allowFileUrl: true })
    expect(entry).toMatchObject({ name: 'acme-voice', repo: url, dir: path.join(home, '.aimaestro', 'agent-types', 'acme-voice') })
    expect(entry.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(installedTypes(home, warn)['acme-voice']).toMatchObject({ base: 'jarvis', commit: entry.commit })
    await expect(addTypeFromRepo({ repo: url }, home, { allowFileUrl: true })).rejects.toThrow(/already on this host/)

    expect(await checkTypeUpdate('acme-voice', home)).toMatchObject({ updateAvailable: false, changes: [] })
    fs.writeFileSync(path.join(src, 'prompts/talk.md'), 'v2')
    const v2 = commitAll(src, 'Calmer talk')
    const check = await checkTypeUpdate('acme-voice', home)
    expect(check).toMatchObject({ updateAvailable: true, latest: v2 })
    expect(check.changes[0]).toMatch(/Calmer talk/)
    // Nothing changes until the operator applies it
    expect(typeConfigFor({ type: 'jarvis', customType: 'acme-voice' }, installedTypes(home, warn))!.parts.talk).toBe('v1')
    await updateTypeTo('acme-voice', v2, home)
    expect(typeConfigFor({ type: 'jarvis', customType: 'acme-voice' }, installedTypes(home, warn))!.parts.talk).toBe('v2')

    // A commit whose manifest breaks is not applied
    fs.writeFileSync(path.join(src, 'agent-type.json'), JSON.stringify(acmeVoice({ name: 'renamed' })))
    const bad = commitAll(src, 'rename')
    await checkTypeUpdate('acme-voice', home)
    await expect(updateTypeTo('acme-voice', bad, home)).rejects.toThrow(/renames the type/)
    expect(installedTypes(home, warn)['acme-voice'].commit).toBe(v2)

    expect(setTypeAllowSafety('acme-voice', true, home)).toEqual({ name: 'acme-voice', allowSafety: true })
    expect(removeType('acme-voice', home)).toEqual({ name: 'acme-voice', removed: true })
    expect(installedTypes(home, warn)).toEqual({})
    expect(fs.existsSync(entry.dir)).toBe(false)
  })

  it('refuses bad input and a repo without a good manifest, leaving nothing behind', async () => {
    const { addTypeFromRepo, removeType, typesDir } = await import('@/lib/agent-types.mjs')
    for (const repo of ['-oProxyCommand=x', 'file:///etc', '/tmp/x', '', 'https://x y']) {
      await expect(addTypeFromRepo({ repo }, home)).rejects.toThrow(/https/)
    }
    await expect(addTypeFromRepo({ repo: 'https://example.com/x.git', ref: '--upload-pack=x' }, home)).rejects.toThrow(/ref/)
    const broken = repo({ agentType: 1, name: 'simple', extends: 'jarvis' })
    await expect(addTypeFromRepo({ repo: `file://${broken}` }, home, { allowFileUrl: true })).rejects.toThrow(/built-in/)
    expect(fs.readdirSync(typesDir(home))).toEqual([])
    expect(() => removeType('nope', home)).toThrow(/No agent type named nope/)
  })
})

describe('skills a type ships', () => {
  it('copies them into the agent folder with a marker, never over the agent\'s own, and takes them away with the type', async () => {
    const { applyTypeSkills, SKILL_MARKER } = await import('@/lib/agent-types.mjs')
    const outside = path.join(home, 'secret.txt'); fs.writeFileSync(outside, 'x')
    const dir = typeDir('acme-voice', acmeVoice({ skills: ['skills/greet', 'skills/notes'] }), {
      'prompts/talk.md': 't', 'skills/greet/SKILL.md': '---\nname: greet\n---\nGreet.', 'skills/greet/ref.md': 'r', 'skills/notes/SKILL.md': '---\nname: notes\n---\nNotes.',
    })
    fs.symlinkSync(outside, path.join(dir, 'skills/greet/leak.txt'))
    list([{ name: 'acme-voice', dir, commit: 'abc1234' }])
    const types = installedTypes(home, warn)
    const wd = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-agent-'))
    // The agent's own skill with the same name as one of the type's
    fs.mkdirSync(path.join(wd, '.claude/skills/notes'), { recursive: true })
    fs.writeFileSync(path.join(wd, '.claude/skills/notes/SKILL.md'), 'mine')

    const agent = { name: 'a', workingDirectory: wd, type: 'jarvis', customType: 'acme-voice' }
    expect(applyTypeSkills(agent, types)).toEqual({ installed: ['greet'], removed: [], skipped: ['notes'] })
    expect(fs.readFileSync(path.join(wd, '.claude/skills/greet/ref.md'), 'utf8')).toBe('r')
    expect(fs.existsSync(path.join(wd, '.claude/skills/greet/leak.txt'))).toBe(false)
    expect(JSON.parse(fs.readFileSync(path.join(wd, '.claude/skills/greet', SKILL_MARKER), 'utf8'))).toEqual({ type: 'acme-voice', commit: 'abc1234' })
    expect(fs.readFileSync(path.join(wd, '.claude/skills/notes/SKILL.md'), 'utf8')).toBe('mine')

    // Applying again replaces the type's copy with the current one
    fs.writeFileSync(path.join(dir, 'skills/greet/ref.md'), 'r2')
    applyTypeSkills(agent, installedTypes(home, warn))
    expect(fs.readFileSync(path.join(wd, '.claude/skills/greet/ref.md'), 'utf8')).toBe('r2')

    // Back to plain Jarvis: the type's skills go, the agent's own stay
    expect(applyTypeSkills({ ...agent, customType: undefined }, types)).toEqual({ installed: [], removed: ['greet'], skipped: [] })
    expect(fs.existsSync(path.join(wd, '.claude/skills/notes/SKILL.md'))).toBe(true)
    // No folder: nothing to do
    expect(applyTypeSkills({ ...agent, workingDirectory: path.join(home, 'gone') }, types)).toEqual({ installed: [], removed: [], skipped: [] })
  })

  it('refuses skill entries that are not skill folders inside the type', () => {
    const dir = typeDir('bad-skills', acmeVoice({ name: 'bad-skills', skills: ['skills/none', '../..', 'skills/Bad_Name', 'skills/ok', 'other/ok'] }), {
      'prompts/talk.md': 't', 'skills/Bad_Name/SKILL.md': 's', 'skills/ok/SKILL.md': 's', 'other/ok/SKILL.md': 's',
    })
    const problems = manifestProblems(JSON.parse(fs.readFileSync(path.join(dir, 'agent-type.json'), 'utf8')), dir)
    expect(problems).toHaveLength(4)
    expect(problems.join(' ')).toMatch(/skills\/none must be a folder/)
    expect(problems.join(' ')).toMatch(/Bad_Name must be lowercase/)
    expect(problems.join(' ')).toMatch(/ok is listed twice/)
  })
})

describe('the modules a type needs (F134)', () => {
  it('checks requires.modules, merges the chain over the base, and names what this host lacks', () => {
    expect(manifestProblems({ agentType: 1, name: 'x-type', extends: 'jarvis', requires: { modules: { 'Bad Name': 1 } } }, os.tmpdir()).join()).toMatch(/requires.modules/)
    expect(manifestProblems({ agentType: 1, name: 'x-type', extends: 'jarvis', requires: { modules: { 'acme-tools': 2 } } }, os.tmpdir())).toEqual([])
    const types = { 'acme-voice': { name: 'acme-voice', label: 'Acme', description: '', base: 'jarvis', extends: 'jarvis', modules: { 'acme-tools': 2 } } }
    const list = typeList(types as any, { jarvisbot: 1 })
    expect(list.find((t: any) => t.name === 'jarvis')).toMatchObject({ requiresModules: { jarvisbot: 1 }, missingModules: [] })
    expect(list.find((t: any) => t.name === 'simple')?.missingModules).toEqual([])
    expect(list.find((t: any) => t.name === 'acme-voice')).toMatchObject({ requiresModules: { jarvisbot: 1, 'acme-tools': 2 }, missingModules: ['acme-tools 2 (not on this host)'] })
    expect(typeList({}, { jarvisbot: 2 }).find((t: any) => t.name === 'jarvis').missingModules).toEqual(['jarvisbot 1 (this host has 2)'])
    expect(typeList({}, null).find((t: any) => t.name === 'jarvis').missingModules).toBeUndefined()
  })
})
