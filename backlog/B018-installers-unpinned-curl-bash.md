# B018 - Installers for agent-identity and agent-files run from main with no checksum

**Status:** Done (agent-identity v0.4.2, agent-files v0.1.1)
**Type:** Bug
**Created:** 2026-10-28
**Source:** Security round, 2026-10-28.

## What the code does

The `install.sh` of `agent-identity` and `agent-files` is run as `curl | bash`, from the `main` branch, with no pinned tag and no checksum.

## Why

Whoever can change `main` (or the path to it) runs code on every machine that installs. Nothing lets the user check what they got.

## Work

- Document install commands that name a release tag, not `main`.
- Publish a `SHA256SUMS` file with each release; show the verify step (download, check, then run) in the docs.
- Have `install.sh` refuse to run unpinned, or warn, unless a flag allows it.
- Update the skills and docs that quote the `curl | bash` line.
- A CI check that the pinned tag and the checksum file exist for each release.

## Done 2026-12-02

- Both installers fetched each script from `main` themselves, so pinning `install.sh` alone pinned nothing. Each release now carries `<repo>-<tag>.tar.gz` (made with `git archive` from the tag) and `SHA256SUMS`, attached by a `release-assets` workflow that also downloads and verifies them (it is the CI check; it can be run by hand for an older tag). agent-identity#29, agent-files#3; releases agent-identity v0.4.2 and agent-files v0.1.1 carry them, and the README steps were run as written and pass.
- READMEs: the verified install (download, `shasum -a 256 -c`, extract, `./install.sh`) comes first. agent-identity keeps a quick install that pins a tag.
- `install.sh` piped from the web fetches from `INSTALL_REF` and warns when that is `main` (warn, not refuse, so existing scripts keep working). Checked: unpinned warns; `INSTALL_REF=v0.4.1` installs byte-identical scripts from the tag.
- No skill or AI Maestro doc quoted the `curl | bash` line.
