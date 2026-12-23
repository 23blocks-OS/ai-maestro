### Fixed
- **Chats of agents with a very long conversation open again** — a conversation file over 512 MB showed "Cannot create a string longer than 0x1fffffe8 characters" in the web app and the phone app, and its live updates stopped. The chat now reads the file in pieces.
- **A live message that was read while the agent was still writing it is no longer lost** until the chat is opened again.
