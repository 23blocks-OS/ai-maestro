/** #780: libraries and build output are left out of the code index in every folder, not only at the top of the project. */
import { it, expect, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { parseProject } from '@/lib/rag/parsers'

it.each([
  ['typescript', 'package.json', '{"devDependencies":{"typescript":"5"}}', 'ts', 'export function own() { return 1 }\n', 'dist'],
  ['python', 'requirements.txt', 'flask\n', 'py', 'def own():\n    return 1\n', '.venv'],
  ['ruby', 'Gemfile', "source 'https://rubygems.org'\n", 'rb', 'class Own\n  def a\n  end\nend\n', 'coverage'],
])('%s: only the code of the project', async (_type, marker, markerText, ext, code, generated) => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'code-excl-'))
  try {
    const write = (p: string, text: string) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), text) }
    write(marker, markerText)
    write(`lib/api/own.${ext}`, code)
    write(`node_modules/dep/index.${ext}`, code)
    write(`lib/api/node_modules/dep/index.${ext}`, code)
    write(`lib/api/${generated}/out.${ext}`, code)
    const { files } = await parseProject(root)
    expect(files.map((f: any) => f.path ?? f.filePath)).toHaveLength(1)
    expect(JSON.stringify(files[0])).toContain(`own.${ext}`)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
