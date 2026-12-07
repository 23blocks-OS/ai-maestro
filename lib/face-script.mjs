/**
 * The face script modules get from `host.ui.faceScript()` (lib/face-entry.tsx bundled with components/AgentFace.tsx).
 * AI Maestro owns its component and builds it, so a module never bundles AI Maestro's source. Built once per process.
 */
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
let built = null

export function faceScript() {
  built ??= (async () => {
    const esbuild = await import('esbuild')
    // React is the page's own, so the script maps 'react' and 'react-dom' to window.React and window.ReactDOM
    const globals = { name: 'page-globals', setup(b) {
      b.onResolve({ filter: /^react(-dom)?(\/.*)?$/ }, (a) => ({ path: a.path, namespace: 'page-global' }))
      b.onLoad({ filter: /.*/, namespace: 'page-global' }, (a) => ({ contents: `module.exports = ${a.path.startsWith('react-dom') ? 'window.ReactDOM' : 'window.React'}`, loader: 'js' }))
    } }
    const out = await esbuild.build({
      entryPoints: [path.join(ROOT, 'lib', 'face-entry.tsx')], bundle: true, write: false, format: 'iife', globalName: 'AIMaestroFace',
      platform: 'browser', target: 'es2020', minify: true, jsx: 'transform', absWorkingDir: ROOT, tsconfig: path.join(ROOT, 'tsconfig.json'),
      plugins: [globals], logLevel: 'silent',
    })
    return Buffer.from(out.outputFiles[0].contents)
  })().catch((err) => { built = null; throw err })
  return built
}
