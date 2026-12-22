### Fixed
- **Mail to an agent on a provider with a three-part name arrives** (plugin 1.19.82) — a message or reply to `name@workspace.amp.example.com` lost the workspace part and was refused as `recipient_not_found`. The whole address is now kept, and valid mail from such a provider reads as verified instead of "UNVERIFIED" or "BAD SIGNATURE".
