# ADR 0021: Several notes built overnight as one batch, with their questions asked first

## Status
Proposed (2026-12-26). Builds on ADR 0005 to 0009, 0019 and 0020 (pick, then send). Changes nothing for builds outside a batch.

## Context
Asked by voice on 2026-12-26: "I want an option where [it] asks me for clarification beforehand about … each of my notes before I start … and all of them would be finished when I get up."

Several notes could already be started or put in the automatic list. But a build that has a question or needs a permission waits, and at night nobody answers, so the morning finds a row of builds that stopped at their first question. And this Mac has crashed from too much running at once (2026-12-23).

## Decision
1. **Three steps, one page on the phone.** Pick notes on the Notes page; DevOS reads them and shows their questions together; "Start batch" starts them. Nothing is built, and no branch is made, before that tap. A note that can't be built (no project, no code folder, tasks not allowed there) says why, and can be moved or left out.
2. **Reading a note is read-only and runs by itself,** so it stands behind the assessments' fence (ADR 0018): no writing, no secrets. Sonnet at medium effort, at most 6 minutes. It gives what it understood, at most 5 questions (unclear scope, a choice only the developer can make, a permission the work will need) and what will be left for them. No questions is a good result. A reading that fails doesn't keep the note out.
3. **Answers are picked, then sent,** a note at a time, with their own words (typed or spoken) beside or instead of a choice. What is picked and not sent stays on the phone; what is sent is on the Mac. A skipped choice is the build's to make, and it says what it assumed. **A permission left open is not given.**
4. **A permission given beforehand covers what the card shows, for that build only:** the exact commands listed. The guard's list still wins (ADR 0008), so a push, a deploy, `rm -rf` or an open-ended `node *` can't be allowed this way. In a project that isn't on "Don't ask" there is one more question, asked by DevOS itself: may this build run commands in its own copy without asking? Without it nothing could be tested at night (seen with the first real build).
5. **Each note is an ordinary build** on its own branch (ADR 0005), with the note, the questions and the answers in its instructions. Nothing is merged, pushed or deployed.
6. **Nothing in the night waits for the developer.** A question or a permission request is refused at once, with what to do instead: make a safe choice and say so, or, when a wrong guess would do harm, ask with `request_from_developer` and end the turn. That note is "needs you" and the next one starts; answered in the morning, the build carries on. Each build ends with `batch_report`: finished or not, what it assumed, what is left.
7. **At most two builds at once, counting every build in DevOS,** asked in one place, `noRoom()` in `batch.ts`. It is a stand-in: with the queue of ADR 0020 (limits that keep the Mac up) merged, its body becomes that branch's check, and there is one queue.
8. **What can be waited out is waited out,** and the report says so: a used-up session (the build goes on in its own session after the reset), no internet (ADR 0009), a restart of the companion (at most 3 per build). The weekly limit is not a night's wait: the batch ends and says what didn't start. A build silent for half an hour is stopped and set aside; background commands left by a finished build are ended after 15 minutes.
9. **One notification when it ends, without a sound at night,** and one when the questions are ready. The batch's page is then the report, what needs the developer first.
10. The Mac is kept awake for the whole batch, also between builds and while it waits (ADR 0007). On battery the phone says so before the start.

## Alternatives considered
- **One agent that works through all notes:** one branch for everything, so one bad note spoils the review of the others, and a full context by the third.
- **Letting builds ask at night and wait:** what exists today. One question at 1:00 holds a place until the morning.
- **Letting builds answer every question themselves:** a wrong guess about scope wastes the night. Asking first is the point of the request.
- **Using the automatic list (`autorun.ts`):** it runs one task at a time, only near a usage reset, and has no notion of notes that belong together. The batch uses its limit detection and its continue message.
- **A queue of its own:** ADR 0020 has one, not merged yet. Two would each count to two.

## Consequences
+ The developer answers for a few minutes in the evening and reviews finished branches in the morning.
+ A batch build is an ordinary build: a follow-up, a stop or a merge works as always, and from then on it asks and notifies like any other.
− Reading the notes costs a Sonnet run each, before anything is built.
− Builds in one project don't see each other's work: two notes that touch the same files can conflict at the second merge.
− Two builds at once is a guess for this Mac until ADR 0020's measured limit is merged.
? Whether the questions are the right ones shows only with real notes. The page lets them add or correct what was understood.
