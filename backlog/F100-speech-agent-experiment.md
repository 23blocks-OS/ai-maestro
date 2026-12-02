# F100 — Experiment: a fast speaking side of the agent answers at its devices

**Status:** Blocked (paused 2026-12-01: stabilisation first, no new work until the fixes from the architecture review ship). Before: (live on Lola since 0.106.105, tested at the MacBook: about 2.5 s a turn, 0.75 s to "Let me check." on turns that do work; the phone next, with TestFlight 1.0.4. Spec: jarvisbot `docs/aimaestro/SPEC-SPEECH-AGENT.md` (private))
**Type:** Feature
**Created:** 2026-11-07

## Description

Behind a per-agent flag, off by default, a fast, streaming part of the same agent talks with a person at one of its devices. It is the agent (Lola), with her personality from her own card, not a separate identity. It answers what it can at once, says "let me check" for real work, and hands that work to the main session through a direct, two-way channel with no inbox, carrying who asked. It stays warm while a device is in use. Today's path is the default and does not change. Juan's idea (2026-11-07). Spike done: Sonnet 5.5, first sentence in 1.6 to 2.4 s.

## Why It's Needed

After hearing and speaking were made fast (0.106.100 to 0.106.104), most of the wait at a device is one step of a large model over a large context (Lola: about 89,000 tokens per step), and nothing is spoken until the reply is finished. A conversation needs one to two seconds.

## Business Case

- Talking to an agent at a device, or later on the phone or a call, feels like talking to someone.
- The hand-off is the first working agent-to-agent channel faster than AMP mail: the base for a protocol proposal (the AMP-RTC drafts).
- It is the fast voice layer that V1 calls (F059) need, tried first where we control both ends.

## Implementation Plan

See the spec, section 11: a spike to measure Haiku 5.5 and Sonnet 5.5 first, then the flag and routing, the hand-off (`ask_lola`, `aimaestro-speech-reply.sh`), streaming speech, the chat lines, and the test with the flag off and on. Decisions for Juan in section 10. Related: F059, F068, F092, F098, F099. Effort: spike S; the experiment M to L.
