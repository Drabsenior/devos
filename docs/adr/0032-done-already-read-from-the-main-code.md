# ADR 0032: Before something shows as due, DevOS looks for it in the main code

## Status
Proposed (2026-12-28).

## Context
Said by voice on 2026-12-27: "on the due lists or whatever reminders … it keeps showing the task I already finished … check the code and make sure if this code is done or not". Asked before building, the developer chose: a coding task is finished when it is **in the main code**; DevOS then **marks it done and shows why**; when it **can't tell, it keeps showing it**; and it checks **when the code changes**.

## Decision
1. **What is checked** (`companion/src/donecheck.ts`): open notes and reminders that have a date or come back within a day, dated threads, and CRM activities with a deadline. Not: notes in the Done list (built), ones brought back from it or reopened after their build merged, what is being built or waits for review on its branch, personal threads, activities whose assessment says no code work.
2. **The main code** is the default branch (origin's HEAD, else `main`, `master`, or the only branch), local or `origin/`, whichever is ahead. Nothing is fetched.
3. **A thread's own merged build** says it's done, with no Claude run. (A note whose build merges goes to Done by itself.)
4. **Otherwise Claude** (Sonnet; `DEVOS_CHECK_MODEL`) reads the project, one run for up to 8 items. It has five tools that read what is committed at that commit of main: no working tree, no shell, no other folders, no files of secrets. It runs by itself on text other people may have written, like the assessments, so it can change nothing.
5. **"Done" must be checkable:** the run read something, and the commit or file it cites is on main. Anything else is "can't tell".
6. **Again only when main moves** (and at most every half hour per item from the periodic look). What code can't show (a call, a payment, a deploy) is asked once. Words that change are read again.
7. **Marked done** means the note or reminder's Done status (`deployed`, which puts a note in the Done list), the thread `done`, the activity done in DevOS only; the CRM is never written to. `done_why` is kept and shown on the Due page, with **Not done**. Once reopened, it isn't marked again for the same words.
8. **Before a push:** reminders and "due today" wait for their check (4 minutes at most; a failed check holds nothing back).
9. **Which project** for a reminder (they belong to none): the one it names, else one small Haiku call picks, or none.

## Alternatives considered
- **A button asking "is this done?":** what the developer asked to stop doing.
- **Reading the checkout (Read, Grep):** shows uncommitted and branch work, which is not "in the main code", and reaches files git doesn't have, `.env` among them.
- **A temporary worktree of main:** changes the repository's records, and a full copy per check.
- **Checking on a timer:** spends usage on code that hasn't changed.
- **Hiding what hasn't been checked yet:** a failed check would hide real work.

## Consequences
- The check spends plan usage. It is skipped while the 5-hour window is 90% used or the Mac's memory is tight.
- Work that spans two repositories is usually "can't tell", and stays.
- A wrong "done" is possible: it is listed with why for two weeks, one tap from coming back.
- A note marked this way shows "Done (in the code)"; it is not a statement that it was deployed.
