/** scripts/release.mjs: PR notes in changes/ fold into one CHANGELOG section per release */
import { describe, it, expect } from 'vitest'
import { foldNotes, addRelease } from '../scripts/release.mjs'

describe('release notes', () => {
  it('groups notes by heading in Keep a Changelog order and puts the section first', () => {
    const body = foldNotes(['### Fixed\n- **a** one\n', '### Added\n- **b** two\n\n### Fixed\n- **c** three\n', '- **d** no heading\n'])
    expect(body).toBe('### Added\n- **b** two\n\n### Changed\n- **d** no heading\n\n### Fixed\n- **a** one\n- **c** three')
    const log = addRelease('# Changelog\n\nIntro.\n\n## [1.0.0] - 2026-01-01\n- old\n', '1.0.1', '2026-12-02', body)
    expect(log).toMatch(/Intro\.\n\n## \[1\.0\.1\] - 2026-12-02\n\n### Added[\s\S]*three\n\n## \[1\.0\.0\]/)
  })
})
