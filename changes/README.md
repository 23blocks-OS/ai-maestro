# Unreleased changes

Each pull request adds one file here, named after its branch (`changes/fix-host-status.md`), instead of editing
`CHANGELOG.md` or the version. Write it like a CHANGELOG entry:

```markdown
### Fixed
- **What a user sees** — what was wrong and what changed.
```

Use the headings Added, Changed, Fixed, Removed or Security. A release (`node scripts/release.mjs patch`) bumps the
version once, moves every file here into `CHANGELOG.md` under that version and deletes them.
