### Fixed
- **A failed update says so** — when the app could not be built, `update-aimaestro.sh` still ended with "Update Complete" and exit code 0. It now ends with "Update FAILED" and exit code 1. The old version keeps running, as before. `ai-maestro update` on Windows passes the code on.
