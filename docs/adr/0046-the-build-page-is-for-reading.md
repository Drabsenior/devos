# ADR 0046: The build's page is for reading

## Status
Accepted (2026-12-30).

## Context
"Make the content in the middle … as big as possible. Currently, that content is being squished by the selectable things at
the bottom and the session name … and tasks on the top", and "a small expand button … in full screen, so I can read it
without interruption". Asked beforehand: the choices folded into a slim bar; top and bottom both compact all the time and
hidden while scrolling up to read; the expand button shows the whole log.

## Decision
1. **One bar on top**: the project, and under it the state and the start of the request; a tap there shows all of it, the
   folder and the model. The conversation, terminal, settings, notifications and Home are in its menu. The connection shows
   only when something is wrong with it.
2. **What Claude waits for is one slim bar** that says what it is ("Claude asks: …"). A tap opens it, another folds it; what
   you had started stays. It folds by itself once nothing waits, and is never hidden.
3. **One row of buttons at the bottom**: what you need next. Change project, Preview, Run on phone and running by itself are under ⋯.
4. **Scrolling up hides both bars** on a screen under 600 wide, never while the keyboard is up or the microphone is on. They come
   back at the end; "To the bottom" is always there meanwhile. They go only once you are further up than they are tall:
   hiding them brings the end closer, and they would come straight back.
5. **Full screen is a page of its own** with the log and one small button, opened where you were reading; closing it leaves
   you where you stopped.
6. **While the answers are open** on a phone (added 2026-12-31: with many buttons, the build's message was left a small
   window to scroll in): the top bar is a thin line that a tap turns back into the bar; the answers are smaller and take at
   most half the room; the row of buttons at the bottom steps aside (Stop stays while it works); and the full-screen button
   sits over the message. Folding the answers brings everything back.

## Consequences
+ On the developer's phone size the log has about two thirds of a finished build's page, and nearly all of it while reading.
− Answering a question on this page takes one more tap. Home and the conversation's page show it opened, as before.
