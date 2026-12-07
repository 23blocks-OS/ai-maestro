# module-kit

For people who write AI Maestro Modules (docs/SPEC-MODULES.md).

- `fake-host.mjs`: a fake host API v1 for a module's own tests. Same shape as the real one in `lib/module-host.mjs`
  (`tests/module-host.test.ts` checks it). Point your tests at an AI Maestro checkout with `AIMAESTRO_DIR` and import
  it from there, as the example module does: https://github.com/23blocks-OS/aimaestro-module-example
- AI Maestro's own manifest check is `checkManifest` in `lib/modules.mjs`.
