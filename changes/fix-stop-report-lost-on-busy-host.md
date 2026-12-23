### Fixed
- **Notices reach an idle agent again when the computer was very busy at the end of its turn** — the hook could run out of time before it reported that the turn had ended, and AI Maestro then held new messages for up to 15 minutes. The end of the turn is now always written, and the wake path reads it.
- **Plugin 1.19.86** — join a message provider by link, without copying a key (`amp-register.sh --provider <host> --link`); an inbox that cannot be read says so instead of looking empty.
