### Changed
- **Versions move per release, not per pull request.** A PR adds a note in `changes/` instead of bumping the version and editing `CHANGELOG.md`, so PRs no longer conflict and can merge in parallel. `node scripts/release.mjs patch` bumps once and moves the notes into the changelog.
