### Fixed
- **Chat: the end of a dictated message no longer comes back in the next one** — pressing Enter while dictation (or an IME) still held its last phrase sent the message and cleared the box, then the browser committed that phrase back into the box, so it went out again at the start of the next message. An Enter that commits marked text now only commits it; the next Enter sends.
