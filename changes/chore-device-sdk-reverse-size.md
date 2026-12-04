### Fixed
- Devices: a video clip (S010 `display.video`) reaches a device that connects to AI Maestro. The device SDK's reverse hub refused any request over 800,000 bytes with 413; it now takes up to one packet (2,200,000 bytes). Copied from agent-device-protocol #78.
