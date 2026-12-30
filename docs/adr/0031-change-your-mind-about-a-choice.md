# ADR 0031: One tap picks, and another tap changes it

## Status
Proposed (2026-12-29). Replaces point 1 of ADR 0020 (pick, then Send).

## Context
Asked 2026-12-29: "I select one choice, but I want to stop and change my mind and pick another choice", pick one or several,
and fewer steps and buttons. Answered beforehand: it is about the buttons under replies, what is offered after a memo and
Claude's question card; another pick stops the first and starts clean; two picks run as one task, in order.

## Decision
1. **Buttons under a reply (a chat's or a manager's, ADR 0034) or a finished build (its page or its next-step card,
   ADR 0029):** one tap sends. Holding one (or a right click) picks several, which go with
   Send as a numbered list, "in this order, as one task". The buttons stay: tapping another replaces the first pick, until
   something else is said, the build asks something new, or it is merged.
2. **After a memo:** the new-note sheet shows two buttons and "Other…". Where it went shows as "You picked: …" with
   Change (on the task, the note, the memo's card and the snack bar). Its actions exclude each other, so there is no
   picking of several here.
3. **Claude's question card:** taps as before (pick, then Answer), because go-aheads for irreversible steps are asked
   there. Holding adds a second pick where one was asked for. After answering: "You answered: … Change".
4. **Stop, start clean** (`companion/src/takeback.ts`): the run is stopped and waited for. A build the first pick started
   is discarded, also one started by tapping a manager's Build card; one it only sent a message to, or asked, has its copy put back to how it was at that moment (a commit of
   the whole copy is made before every pick and answer). Then the new pick runs.
5. **What is never undone:** merged work; the developer's own checkout (a session in "your folder" is stopped and told to
   say what it left); pushes, deploys and anything a chat or command did outside a task's copy; a build the developer has
   typed more to since. What is taken back stays under `refs/devos/replaced/<task>`.
6. **Work that had already finished** is taken back only after "Change your pick?" is confirmed. While it still runs, one
   tap is enough.

## Alternatives considered
- **Keep Send and only allow switching afterwards:** no fewer steps.
- **A "Pick several" button:** one more button, when fewer were asked for.
- **Tell Claude to undo its own edits:** it may miss some; putting the copy back is exact.

## Consequences
+ One tap for one answer, and a wrong tap is cheap to correct.
− A wrong tap on "yes, do it" now acts at once (a push or deploy still has its own card).
− Holding is hidden; a line under the buttons says it.
− The note's chat keeps both picks in its history.
