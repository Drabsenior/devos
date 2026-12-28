# ADR 0020: Pick then Send, and Stop for a chat reply

## Status
Proposed (2026-12-25). Point 1 is replaced by ADR 0031 (2026-12-29). Replaces "a tap sends that answer" in point 3 of ADR 0019. The push/deploy card is unchanged.

## Context
Asked 2026-12-25: a tapped choice couldn't be taken back, two couldn't be picked, and a chat reply had no Stop (a build has one).

## Decision
1. **Choices under a question are picked, then sent.** A tap picks or unpicks; Send (off until something is picked) sends the picked answers as one message, one per line, in the order shown, and locks them. A single choice needs Send too.
2. **A reply being written has a Stop** (`POST /api/chats/:id/stop {message_id}`). It ends the reply's process and any card it waits on, keeps what was written plus "> Stopped.", and undoes nothing. The stopped reply counts as said, so the next message can redirect it. The phone keeps a Stop until the Mac has it, like a build's; it names the reply, so a late one can't end a newer reply.
3. **A build the reply already started is not stopped with it:** it has its own Stop.

## Alternatives considered
- **A new "stopped" message status:** every screen and the history would need to learn it; "done" with a line saying so is what a card ended by another message already does.

## Consequences
+ A choice can be changed or combined before anything runs.
− Answering with one choice takes two taps.
− Combined choices can contradict each other (Yes and No); Claude reads them as written.
