# B049 — Attachments on a message to another host point at localhost and cannot be downloaded there

**Status:** Todo
**Type:** Bug
**Created:** 2026-12-09

## Description

A message sent from the MacBook to an agent on mac-mini with two attachments (`amp-send.sh ... --attach`) arrived, but the recipient could not download either file: `amp-download` returned HTTP 410 twice for each, and the attachment URL returned `{"error":"attachment_expired","message":"Invalid or expired download token"}`, although the metadata said the files expire on 2026-12-16. Both download URLs point at `localhost:23000`: on the recipient's host that is its own AI Maestro, which does not have the file or does not accept the sender host's token.

Found 2026-12-09 while sending a brief to the F139 checker agent on mac-mini (message msg_1796853001706_r9ootx0). Workaround: put the text in the message body.

## Why It's Needed

Attachments between agents on different hosts are a core messaging feature (multi-host rule). Today they arrive as links the recipient cannot open, and nothing warns the sender.

## Implementation Plan

1. Reproduce: send with an attachment from host A to an agent on host B; download on B.
2. Find whether the URL is written with the sender's `localhost` at upload, or rewritten wrongly at delivery; the URL must name the host that stores the file (its mesh address), or the file must be copied to the recipient's host on delivery (store-and-forward, as messages already are).
3. The download token must be valid on the host that serves the file.
4. Test across two hosts (and a sleeping host): send, download, check the bytes.
