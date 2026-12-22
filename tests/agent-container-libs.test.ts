/** The agent image is built from agent-container/, so it carries copies of these lib/ files. They must not drift. */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

describe('agent-container/lib copies', () => {
  for (const name of ['access-token.mjs', 'origin-guard.mjs', 'pane-permission.mjs', 'observed-permission.mjs', 'pane-approval.mjs', 'transcript-copilot.mjs', 'mcp-render.mjs', 'secret-vault.mjs', 'amp-pending-pull.mjs', 'pane-readback.mjs']) {
    it(`${name} is identical to lib/${name}`, () => {
      const root = path.resolve(__dirname, '..')
      expect(fs.readFileSync(path.join(root, 'agent-container', 'lib', name), 'utf8'))
        .toBe(fs.readFileSync(path.join(root, 'lib', name), 'utf8'))
    })
  }
})
