#!/usr/bin/env node
/** Build docs/api/openapi.json and docs/api/ROUTES.md from docs/api/paths/*.json. `--check` fails when they are out of date. */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'api')
const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
const files = fs.readdirSync(path.join(dir, 'paths')).filter((f) => f.endsWith('.json')).sort()

const paths = {}
for (const f of files) {
  for (const [p, item] of Object.entries(read(`paths/${f}`))) {
    if (paths[p]) throw new Error(`${p} is described twice (second time in paths/${f})`)
    paths[p] = item
  }
}
const sorted = Object.fromEntries(Object.entries(paths).sort(([a], [b]) => (a < b ? -1 : 1)))

const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'AI Maestro',
    version: '1',
    description: 'Operations with x-internal: true are not part of the contract. See README.md in this folder.',
    license: { name: 'MIT', identifier: 'MIT' },
  },
  servers: [{ url: 'http://localhost:23000' }],
  security: [{}, { accessToken: [] }],
  paths: sorted,
  components: { securitySchemes: { accessToken: { type: 'http', scheme: 'bearer', description: 'Only on a host with an access token' } } },
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete']
const ops = Object.entries(sorted).flatMap(([p, item]) => METHODS.filter((m) => item[m]).map((m) => ({ p, m, op: item[m] })))
const table = (list) => ['| Route | What it does |', '|---|---|', ...list.map(({ p, m, op }) =>
  `| \`${m.toUpperCase()} ${p}\` | ${op.summary.replace(/\|/g, '\\|')}${op.deprecated ? ' **Deprecated.**' : ''} |`)].join('\n')
const pub = ops.filter((o) => !o.op['x-internal'])
const internal = ops.filter((o) => o.op['x-internal'])
const routes = `# Routes

Built by \`node scripts/build-api-docs.mjs\`; do not edit. Inputs and outputs are in \`openapi.json\`. What public and internal mean: [README](README.md).

## Public (${pub.length})

${table(pub)}

## Internal (${internal.length})

These can change in any release.

${table(internal)}
`

const out = { 'openapi.json': JSON.stringify(openapi, null, 1) + '\n', 'ROUTES.md': routes }
for (const [f, text] of Object.entries(out)) {
  const file = path.join(dir, f)
  if (process.argv.includes('--check')) {
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') !== text) {
      console.error(`docs/api/${f} is out of date: run node scripts/build-api-docs.mjs`)
      process.exitCode = 1
    }
  } else fs.writeFileSync(file, text)
}
