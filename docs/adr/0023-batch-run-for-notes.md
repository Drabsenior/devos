# ADR 0023: Several notes built as one batch, at any time, with their questions asked first

## Status
Proposed (2026-12-26; decisions 12 and 13 added 2026-12-29). Builds on ADR 0005 to 0009 and 0019. Extended by ADR 0025 (notes of one project fit together, one tap merges them, new notes join a running batch). Changes nothing for builds outside a batch.

## Context
Asked by voice on 2026-12-26: "I want an option where [it] asks me for clarification beforehand about … each of my notes before I start … and all of them would be finished when I get up." And after a first version made for the night: "It doesn't have to be overnight, I should have an option to run it any time."

Several notes could already be started or put in the automatic list. But a build that has a question or needs a permission waits, and whoever started five of them to do something else comes back to a row of builds that stopped at their first question. And this Mac has crashed from too much running at once (2026-12-23).

## Decision
1. **Pick, answer, start.** Pick notes on the Notes page, from any project open to tasks. DevOS reads them and asks everything together. "Start batch" starts them right then, at any time of day. Nothing is built, and no branch is made, before that tap. A start time (up to a week ahead) is an option, never needed; until it comes it can be taken back. A note that can't be built says why, and can be moved or left out.
2. **Reading a note is read-only and runs by itself,** so it stands behind the assessments' fence (ADR 0018): no writing, no secrets. Sonnet at medium effort, at most 6 minutes. It gives what it understood, the files it will change, at most 5 questions, at most 6 commands the work will need, and what will be left for the developer. The files are shown, not asked about: a build changes only its own copy, and its branch is reviewed. No questions is a good result. A reading that fails or runs too long is tried once more; if that fails too, the note can still be built, without questions, and the report keeps the reason.
3. **One question system.** A note's questions are one `AskUserQuestion` and each command one `Bash` request in the queue every question and permission goes through (`asks.ts`, table `approvals`), owned by the note (`note_id`) instead of a build or a chat. The phone shows its usual cards and answers at the usual place (`POST /api/approvals/<id>`). Every question has buttons (ADR 0019): one that came without choices gets "Claude decides" and "Leave that part out". Own words, typed or spoken, are an extra. Only on the batch's page may some questions stay open; answers started and not sent are kept on the phone. These requests are listed on that page, not one by one on Home.
4. **The permission memory decides what runs without asking** (ADR 0008), in a batch as anywhere. A command it already allows isn't asked about. An Allow given while preparing is remembered like any other Allow, for later builds too. Denied or left open: not allowed in that build. The guard's list still wins, so a push, a deploy, `rm -rf` or an open-ended `node *` is never offered.
5. **Each note is an ordinary build** in its project, in its own worktree on its own branch (ADR 0005), with the note, the questions and the answers in its instructions. They run project by project, in the order picked.
6. **Nothing is pushed, deployed or merged during a batch.** Pushes and deploys are refused as in every unattended run, and in a batch's builds so are `git merge`, `git pull` and moving another branch, also when the developer sends a follow-up while the batch runs. Their own tap on Merge is theirs, and still works.
7. **Nothing in the middle waits for the developer.** A question or a permission request is refused at once, with what to do instead: make a safe choice and say so, or, when a wrong guess would do harm, ask with `request_from_developer` and end the turn. That note is "needs you" and the next one starts. Answered while the batch runs, the build goes on inside it when there is a place; answered later, it goes on as builds do. Each build ends with `batch_report`: finished or not, what it assumed, what is left.
8. **At most two of its notes at once, and only when the Mac has room.** Whether it has is asked of the queue made for that (branch `devos/d1deae48`, not merged yet): its `capacity.ts` is used here as it is, so there is one answer to "is there room", and no second queue. What waits in that queue goes before the batch's next note.
9. **What can be waited out is waited out,** and the report says so: a used-up session (the build goes on in its own session after the reset), no internet (ADR 0009), a restart of the companion (at most 3 per build). The weekly limit isn't waited for: the batch ends, a build it interrupted is "cut off by your limit" and goes on by itself after the reset, and the rest is "not started", with the reason. A build silent for half an hour is stopped and set aside; background commands left by a finished build are ended after 15 minutes.
10. **The report is the batch's page,** from the start on: done, needs you, failed, cut off by the limit, stopped, not started. The last 20 earlier ones stay there to open at any time. One notification when the questions are ready and one when the batch ends, without a sound in the quiet hours.
11. The Mac is kept awake for the whole batch, also between builds and while it waits, and from the moment a start time is set (ADR 0007). On battery the phone says so before the start.
12. **"Shut the Mac down after it"** (asked 2026-12-29: "as soon as it's finished all the batch runs, it's going to shut down the system itself"). A switch on the batch's page, for this batch only and off unless chosen, before the start or while it runs.
    - It also shuts down when some notes failed, need the developer or were cut off by the limit. A batch they stop, or another batch they begin, keeps the Mac on.
    - It waits for other work: builds, chat replies, DevOS building its own app (ADR 0029), and their own Claude Code sessions at the Mac. What only waits for their tap isn't work, nor is a build that is only a server left running or has gone silent (the times of 9): those would hold the Mac all night. Such a build is interrupted and can be continued.
    - Then a notification gives 5 minutes, with "Keep the Mac on" on the page (without a sound in the quiet hours, and part of the batch's own notification when nothing else is working). Work that begins meanwhile takes it back, and the 5 minutes start again after it.
    - It goes through `powerAction` (System Events), so an app with unsaved work can stop it: nothing is forced, and the phone is told. Whether macOS allows it is checked when the switch is turned on, not in the night.
    - It never happens late. The Mac woken long after its time, or turned on again, stays on. A restart of only the companion gives the whole warning again.
13. **How long, and whether the limit comes first** (asked with it). `estimate.ts` takes the average working time of the project's earlier batch builds (else of all) and the share of the session and of the week that one minute of building used, and plays the batch forward: two at a time, a used-up session waited out, the end at the weekly limit. The page gives the end to 5 minutes, and says when the limit comes first. On 2026-12-29 this Mac's own numbers were 17 minutes a note, and 0.72% of a session and 0.076% of a week per minute. With too few builds it says so.

## Alternatives considered
- **One agent that works through all notes:** one branch for everything, so one bad note spoils the review of the others, and a full context by the third.
- **Letting builds ask and wait:** what exists today. One question holds a place until somebody looks.
- **Letting builds answer every question themselves:** a wrong guess about scope wastes the run. Asking first is the point of the request.
- **Its own question cards, with permissions for one build only** (the first version): a second question system beside `asks.ts`, and the same command asked again in every batch.
- **Using the automatic list (`autorun.ts`):** it runs one task at a time, only near a usage reset, and has no notion of notes that belong together. The batch uses its limit detection and its continue message.
- **A queue of its own, or merging the unmerged one here:** the first would compete with it; the second would change how single builds start, which this must not.

## Consequences
+ The developer answers for a few minutes, whenever it suits, and comes back to finished branches.
+ A batch build is an ordinary build: a follow-up, a stop or a merge works as always, and from then on it asks and notifies like any other.
+ When the queue's branch is merged, `capacity.ts` is the same file in both and the batch needs no change.
− Reading the notes costs a Sonnet run each, before anything is built.
− An Allow while preparing counts for every project from then on, as every Allow does (ADR 0008).
− Builds in one project didn't see each other's work, so two notes that touched the same files could conflict at the second merge: solved in ADR 0025.
− Until the queue's branch is merged, only a batch looks for room on the Mac; builds started by hand still start at once.
− After a shutdown the phone can't reach the Mac, and builds the weekly limit cut off go on only once someone has turned it on and logged in.
− The estimate is an average: a single note took 3 to 50 minutes. Other use of the plan meanwhile isn't in it.
? Whether the questions are the right ones shows only with real notes. When the understanding is wrong, the note itself is changed and read again.
