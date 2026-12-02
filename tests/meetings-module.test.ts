import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { MEETINGS_API, meetingsModulePath, createMeetingsParts } from '@/lib/meetings-module.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meetings-module-'))
const write = (name: string, body: string) => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f }
const root = path.join(__dirname, '..')

describe('the private meetings module', () => {
  it('is looked for in the modules folder unless AIMAESTRO_MEETINGS_MODULE says where', () => {
    expect(meetingsModulePath({}, '/home/x')).toBe('/home/x/.aimaestro/modules/meetings/index.mjs')
    expect(meetingsModulePath({ AIMAESTRO_MEETINGS_MODULE: '/opt/m/index.mjs' }, '/home/x')).toBe('/opt/m/index.mjs')
  })

  it('has no parts without the module, and gives a module this checkout through app() and appDir', async () => {
    expect(await createMeetingsParts(path.join(dir, 'missing.mjs'), root)).toEqual({ parts: null, why: expect.stringMatching(/^no meetings module/) })
    expect((await createMeetingsParts(write('old.mjs', 'export const apiVersion = 0; export async function createParts() {}'), root)).why).toMatch(/apiVersion 0/)
    const ok = write('ok.mjs', `export const apiVersion = ${MEETINGS_API}
      export async function createParts({ app, appDir }) { const { hearingLanguage } = await app('lib/speech.mjs'); return { lang: hearingLanguage({}), appDir } }`)
    expect(await createMeetingsParts(ok, root)).toEqual({ parts: { lang: 'en', appDir: root }, why: '' })
  })

  it('is not in this repo: the meeting room, its coach and presence live in the module', () => {
    for (const p of ['lib/private-parts.mjs', 'lib/meeting-bridge.mjs', 'lib/meeting-server.mjs', 'lib/meeting-presence.ts', 'lib/assemblyai-stream.mjs', 'docs/SPEC-LIVE-MEETING.md']) {
      expect(fs.existsSync(path.join(root, p)), p).toBe(false)
    }
  })
})
