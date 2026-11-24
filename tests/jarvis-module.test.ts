import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { JARVIS_API, jarvisModulePath, loadJarvisModule } from '@/lib/jarvis-module.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-module-'))
const write = (name: string, body: string) => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f }

describe('the private Jarvis module', () => {
  it('is looked for in the modules folder unless AIMAESTRO_JARVIS_MODULE says where', () => {
    expect(jarvisModulePath({}, '/home/x')).toBe('/home/x/.aimaestro/modules/jarvisbot/aimaestro/index.mjs')
    expect(jarvisModulePath({ AIMAESTRO_JARVIS_MODULE: '/opt/j/index.mjs' }, '/home/x')).toBe('/opt/j/index.mjs')
  })

  it('loads a module with the right apiVersion, and says why when it cannot', async () => {
    expect((await loadJarvisModule(path.join(dir, 'missing.mjs'))).why).toMatch(/no Jarvis module/)
    expect((await loadJarvisModule(write('old.mjs', 'export const apiVersion = 0; export function createSpeakingSides() {}'))).why).toMatch(/apiVersion 0/)
    expect((await loadJarvisModule(write('empty.mjs', `export const apiVersion = ${JARVIS_API}`))).why).toMatch(/no createSpeakingSides/)
    expect((await loadJarvisModule(write('broken.mjs', 'export const = ;'))).why).toMatch(/failed to load/)
    const ok = await loadJarvisModule(write('ok.mjs', `export const apiVersion = ${JARVIS_API}; export function createSpeakingSides() { return 'sides' }`))
    expect(ok.module.createSpeakingSides()).toBe('sides')
  })

  it('is not in this repo: the cerebellum stays private', () => {
    expect(fs.existsSync(path.join(__dirname, '..', 'lib', 'cerebellum', 'speaking-side.mjs'))).toBe(false)
  })
})
