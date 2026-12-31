# ADR 0033: What you say while a build works is done after it, one thought at a time

## Status
Proposed (2026-12-29). Builds on ADR 0024 (nothing you send is lost). Numbers 0025 to 0032 are used on `main` or on branches not merged yet.

## Context
Asked by voice on 2026-12-29: "while it's building, I wanna record and queue my next chain of thoughts, because they came so fast … have an option to take the record audio on that, and send it, so when it's finished, it's gonna build it, the next one."

A build's own page had a box and a microphone only once the build had finished. While it worked there was only Stop. The page of a note or an activity could already pass one message on to its working build (`tasks.next_message`), through its chat.

The developer wasn't there for the four open questions, so decisions 1 to 4 are DevOS's choice.

## Decision
1. **The same build goes on with it,** in the same conversation, copy and branch. The next thought is nearly always about what is being built, a new build would start from code without that work, and there is one branch to review. A thought about something else belongs in the + sheet, as before.
2. **Several run one at a time, in the order said.** Each is a turn of its own, and what the turn before it made is committed first. They aren't merged into one message.
3. **Stop and send sends it at once.** Checking the words first would cost the next thought. The words show under "Up next", where each can be read in full and removed until it starts.
4. **Only a build that finished goes on by itself.** When it failed, was stopped, was cut off by a restart, waits for something it asked for, or reported in a batch that part isn't done, they wait, the page says why, and "Start now" starts the first. When the build finishes after all, they follow by themselves. A question or permission in the middle of the work is still "working".
5. **The Mac keeps them, with the task** (`tasks.up_next`), so they show wherever the build does and survive a restart of DevOS. Until the Mac has one, the phone does (ADR 0024). A recording leaves the phone only once its words are kept on the Mac; one without words stays on the phone, with the reason.
6. **They aren't lost with the build.** Discarded: they become notes in its project. Moved to another project: they go along. Merged: the first starts in a fresh copy of the merged code, as any follow-up does.
7. **Commands left running** after the build's last word (a log it follows) get 15 minutes, as in a batch, then they are ended and the next thought starts. Stop ends them at once. **Localhost servers are the exception** (added 2026-12-31: `vite` kept a finished build "working", held up two thoughts for 15 minutes and then went down): when only servers are left, the build is finished and the next thought starts within seconds, and the pages stay up. Claude Code ends its background commands when it ends, so its process is killed instead once its turn is over (`src/localhost.ts`). The next turn is told they're still up. Previews lists them with Stop, and they end when the build is merged, discarded or marked done. A command that runs tests is never taken for a server; in a batch they end as before.
8. **A build that finishes while you are talking** doesn't take the microphone away: the page changes once you are done.

## Alternatives considered
- **A new build per thought:** starts from code without the current work, and two branches that touch the same files conflict at the second merge.
- **All thoughts in one message:** what `next_message` does. A slip in one spoils the turn for all, and none can be removed.
- **Words in the box first, then Send** (as for a follow-up to a finished build): one more step per thought, and the box holds one at a time.
- **Going on after a failure too:** the next thought would build on something broken.

## Consequences
+ Thoughts can be said as they come, and the Mac works through them without anybody tapping.
+ The build's tests and its context are still there for the next thought.
− A misheard thought is built as heard unless it's removed first.
− "Finished" is what the build says. One that ends with a question in its last message counts as finished, and the next thought starts; the question stays in the conversation.
− A build that was in a batch becomes an ordinary one when its next thought starts, as with any follow-up: it asks and notifies again, and the batch ends only after it. Pushing, deploying and merging stay refused while the batch goes on.
− The phone and the Mac must both be new. An older Mac refuses, and the thought stays on the phone.
? Whether thoughts are often about something else. Then "as a new build" belongs beside Remove.
