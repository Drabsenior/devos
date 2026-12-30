# ADR 0044: A Done button, and cleanup that runs by itself

## Status
Accepted (2026-12-24). Replaces "after asking" in ADR 0005, decision 7.

## Context
The developer asked for "automated clean up" and "a straightforward Done button … so it can be removed from the notes and
do a proper clean up". On that day DevOS held 19 build copies, about 9 GB:
- Builds merged by hand kept their copy and branch (nothing ever removed them).
- Finished builds stayed "to review" for ever, also with nothing to merge; so did sessions in the developer's folder.
- A note had no way to be finished with except "Deployed", four taps deep, and it kept reminding.

## Decision
1. **Done is one tap**, on a note (the circle in front of it, or the button on its page) and on a finished build. Both leave the lists
   together, reminders stop, its notifications and open requests go. Undo puts them back.
2. **Unmerged work is never dropped or merged by a plain Done.** It asks: merge then done, done and keep the branch, or throw
   away (asked twice; no Undo).
3. **`done` is a state of its own** for notes, not "deployed", so chats aren't told something is live when it isn't. A build
   keeps the state its run ended in and gets `done_at`. A follow-up on it clears that and opens its note again.
4. **The sweep** (`companion/src/cleanup.ts`: at start, every 6 hours, after each Done) removes the copies of merged,
   discarded and done builds at once, and of other finished builds after 3 quiet days. A branch is deleted only when all its
   commits are in the base branch, or the build was discarded. A follow-up, terminal, preview or run on the phone
   makes the copy again from the branch. Finished tasks with nothing to merge move under Finished after 7 quiet days.
5. **A copy stays** when it has uncommitted changes, commits on no branch, a program running in it, an automatic run
   waiting, or when no DevOS task made it. The Mac's sheet on the phone lists each with the reason. Removal runs without
   `--force`, so git refuses too if something changed in between.
6. Events that only held a passing state (usage, prompts, the Mac) go after 7 days, except the newest of each kind.

## Consequences
+ Disk use follows the work in progress, and the lists show only what is open.
− Files git ignores in a copy (build output, a local database made there) go with it. The `.env` and dependencies are
  copied in again from the checkout; anything else ignored is not.
− An app older than this change shows a done build as finished, and can't show a note in the new state: update both apps.
