### Fixed
- **The Doctor no longer warns that remote agents share a folder.** Each remote agent has its own machine, so its `/workspace` is its own. The shared-folders check now skips them, as agent creation already did.
