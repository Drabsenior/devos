# ADR 0027: DevOS checks by itself whether something is done, and closes it

## Status
Proposed (2026-12-27). Builds on ADR 0018 (the fence around what runs by itself) and 0021 (one set of records).

Since `main` and `desktop-note-box` were joined (2026-12-30) this checker is **off unless `DEVOS_CHECKS=1`**: ADR 0032 does
the same job and was the one running. Which of the two stays is still to be decided.

## Context
Asked by voice on 2026-12-27: "On the due list, reminders and everything, it keeps showing tasks I already finished. Before asking me, or showing something as due, check whether it's already finished. I don't want to manually say 'I have done this'. Just check the code." And in the note: ask only about what the AI can't do, such as a deploy by hand, and for testing by hand, ask how they want to test it.

DevOS knew an item was finished only when a session, a build or the developer said so. On that day there were 269 open threads, 153 of them with a yes/no question, and 49 client activities past their deadline.

## Decision
1. **Look before showing.** Threads, notes, reminders and client activities that are open are checked in the background. One that is due and not checked yet is held out of the due list and counted as "being checked", for an hour at most; a push about it and the morning brief wait a few minutes for the check. A reminder at a time they picked is looked at just before that time, so it isn't late. When checks can't run, everything shows as before. No screen waits for a model.
2. **Four small steps, the cheapest first** (`checker.ts`). *Sort*: Haiku without tools, 40 items to a call, says which items code could show at all. *Look*: Haiku reads the code and git, three items of a project at a time. *Prove*: DevOS itself checks the evidence: the commit exists and is on main or in the checkout, or the file contains the quoted line. *Confirm*: Sonnet tries to refute "done", for the code only; a step by hand the first look found stays asked about. What is left standing is closed.
3. **What comes of it** (`checks.ts`):
   - Done, on main or in the checkout (committed or not, unless the item is about committing): closed. The commit or file is kept, and Undo puts it back. An item put back is not closed by a check again until its words or its build change.
   - Only on a branch: waiting for review, apart from what is still to do.
   - Partly: stays, saying what is left.
   - Code done and a step by hand left, named by the item itself or a deploy nobody automated: only that step is asked about. A test is asked as "How do you want to test it?" with two or three ways; one that Claude can do starts as a build.
   - A call, a payment, an errand, or unsure: stays as it was. Nothing is closed on a guess.
4. **Again only when something changed:** the item's words, its build, or the project's git (compared every three hours, and when a build ends). After new commits, one small call says which items they could touch, and only those are looked at. A folder without git goes by its files.
5. **Read-only and away from secrets.** The items' words can come from clients, so every look has the assessments' fence (ADR 0018), and a secret file is never evidence. Closing a client activity closes it in DevOS only; nothing is written to the CRM. When the client writes on it again, it opens again.
6. **Limits:** 60 looks and confirmations a day, and no more than $2 of them at API prices (`DEVOS_CHECKS_DAILY`, `DEVOS_CHECKS_USD`), half as much again for what a push waits for; none while the session or the week is 85% used (95% for what a push waits for), while memory is short or builds fill the Mac; half an hour's rest after a lost connection or a limit. `DEVOS_CHECKS=1` turns it on.
7. **Never ask whether code is done.** Chats, builds, the brief and the session reader are told to look instead (`recordsRule`, `NEEDS_RULES`), and a stored question about committing or merging isn't shown.

## Alternatives considered
- **Close on the small model's word:** cheaper, but a wrong "done" makes them forget real work, which is worse than a list that is too long.
- **Suggest closing and wait for a tap:** what they asked not to have to do.
- **Check when a screen opens:** always fresh, but a list would wait half a minute for a model.
- **Only DevOS's own build records:** free, but most finished work was done in the developer's own sessions.

## Consequences
+ Finished work leaves the lists by itself, with its evidence, and what is left to answer is only theirs to answer.
+ Chats and builds see the same findings, through the records (ADR 0021).
− The first days work through what is there: up to about 120 looks, at the pace of the daily limits, due ones first. Measured at API prices: a look about $0.01, a confirmation $0.05 to $0.20 an item, so roughly 10 to 20 closings a day. After that only changes cost anything.
− Code that is there but doesn't work can count as done. The confirmation looks for what is missing, but doesn't run the app.
− A project in a folder macOS guards (`~/Downloads`) can't be checked: its items stay, and say why.
− Branch `devos/46a1016e` (the Done button, its own ADR, now 0044) adds the same "done" state for notes. Its lines were taken over word for word to keep that merge easy.
