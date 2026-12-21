### Fixed
- **Copy and paste work when the dashboard is opened by a network address.** On plain `http://` other than localhost (LAN, Tailscale) the browser has no clipboard API. Cmd+V / Ctrl+Shift+V in a terminal did nothing, and Cmd+C in a terminal and the copy button in the chat failed. They now use the browser's own copy and paste there.
