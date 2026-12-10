# Design: do not type over a person (B055, and the rest of B053)

**Status:** for review. No code is written.

## The problem

AI Maestro tells an agent about a message by typing a line into its terminal and pressing Enter. It does not look first. Two things go wrong. Both were measured on Claude Code 2.1.341 on 2026-12-10.

1. **You are typing.** You have written half a line. A message arrives, is added to your line, and Enter sends both as one prompt.
2. **The agent has asked you a question.** The message becomes your answer.

We already wait until the agent is idle, but that does not help: an agent that waits for you counts as idle.

## The rule

> Before automatic text goes into a terminal, look at the terminal. If a person's text is in the box, or a question or menu is open, do not type. Wait.

The agent hears about the message when you send your line or answer the question:

- **Usually at the end of that turn.** The Stop hook already lists unread messages. It does not type.
- **Otherwise within about a minute** after the box is empty, by the queue that already exists.

The message is in the inbox from the start. Only the notice waits.

## What you will notice

- Nothing is added to your line, and nothing answers for you.
- If you leave a half-written line in a terminal, that agent gets no notices there until you send it or delete it. This is the cost.

## What changes

| Place | Today | New |
|---|---|---|
| Message notice (push, queue, sweeper) | types | waits in the queue |
| 5-minute inbox check | types | skips this check |
| Scheduled prompt | types | tries again for 15 minutes, then fails and says why |
| Meeting prompt | types | does not type, and says why |

All four ask one new function. It runs inside the existing pane lock, just before typing.

**It does not change:** routing, addresses, names, signatures, the inbox, the AMP protocol, or what you type in the chat.

## How it sees your text

- **Your line:** the input box is not empty. The existing reader (`paneInputEmpty`) was right in 9 of 9 states, including the grey suggestion, a multi-line draft and an agent at work.
- **A question or menu:** the checks the chat already uses (`paneShowsPermission`, `paneShowsQuestion`).
- **Not sure:** type, as today. A reader that fails must not make an agent deaf.

It starts with Claude Code only. Codex and Grok Build draw their box in a different way, so each is measured before it is added.

## The main risk: an agent that never hears

If the reader sees a line that is not there, the agent gets no notices. The protections:

- A notice that waits does not use up one of the message's three tries, and does not expire after 16 minutes, as it would today.
- The Stop hook still lists unread messages after every turn.
- After 15 minutes the agent shows in Attention: "Messages are waiting: there is text in its terminal".
- `AIM_TYPING_GUARD=off` restores today's behaviour.

One gap stays: a key pressed in the fraction of a second between our text and our Enter is still sent with it.

## Tests

- Each place above: with a draft, with a question, and with an empty box.
- A notice that waits an hour is delivered once, when the box is empty.
- On a private tmux server with a real Claude Code: draft, question, then send. Never on the real tmux server.
- On one real agent, with you typing, before the other hosts get it.

## For you to decide

1. **A line you leave in the box for hours: keep waiting, or type anyway after a time?** Recommended: keep waiting, and show it in Attention. Typing anyway sends your unfinished line.
2. **Do urgent messages wait too?** Recommended: yes. An agent that must reach you can ring your phone.

## Release

Its own release, after your review. It can be undone by itself.
