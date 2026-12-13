### Added
- Devices: the agent's voice streams to a device that offers ADP S014 streamed playback (`speaker.stream`). Each sentence group is fetched from ElevenLabs' streaming endpoint as 16 kHz PCM and sent while it is made, so the device starts speaking about 250 ms after the first audio arrives instead of after the whole sentence. The loudness step runs piece by piece and gives the same samples as the whole-clip path. Devices without `speaker.stream`, other voices, and any streaming failure keep the whole-clip `speaker.play` path. A log line gives the time to the first audio sent. `AIMAESTRO_STREAMED_PLAYBACK=0` turns it off.

### Changed
- Device SDK: copied from the ADP S014 merge commit.
