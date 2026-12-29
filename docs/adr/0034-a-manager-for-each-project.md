# ADR 0034: One manager per project, and the app opens on it

## Status
Proposed (2026-12-29). Point 5 changed the same day for the phone: it opens on Home, and the manager is a tab (ADR 0035).

## Context
Asked on 2026-12-28: "Instead of separate sessions, tasks, and notes, with a hard prompt for each, I want one senior-developer agent that manages my different tasks", with "one centralized place with a chat, a list of … what is built, what is not built, what is merged, and what is not merged". Until now each thing had its own page and its own chat, and starting a build meant going to a note first.

Answers given before the build: one manager per project; it becomes the home; a build starts, and a merge happens, only after a tap; quick lookup is both a list by status and ready-made questions.

## Decision
1. **One ongoing chat per project** (`chats.manager`, `companion/src/manager.ts`), made when it's first talked to. "Unclassified" has one too, for what belongs to no project. It keeps no records of its own: the list on the page and the list in its prompt are both `knowledge.records()` (ADR 0021), grouped as Not started, In progress, To merge and Done, so what it says and what the list says can't differ.
2. **It hands work to builds and doesn't change files itself.** It reads and runs what a chat with full access can (ADR 0018); the edit tools are off, and merging by hand with git is refused. Its own tools: `start_build`, `merge_build`, `add_note`, `mark_record`, `look_back`.
3. **Build and Merge wait for a tap on their card** (as pushes do, ADR 0019). DevOS checks first, so a card only shows what can really be done. The tool itself refuses without the tap, so a permission rule or "Don't ask" can't skip it. A merge card remembers the commit it was made from: if the build changed since, nothing is merged and it asks again. Nothing is pushed or deployed by either.
4. **A build it started reports back in the chat** when it ends, with "Merge it" and "What changed?" as buttons. DevOS writes that message; no Claude call.
5. **The app opens on it**, on the phone and on the Mac, on the project you had last. The old Home is "Overview", first in the menu; everything else stays where it was. The page still says when something elsewhere needs you, and when something you sent is still on the phone (ADR 0024).

## Alternatives considered
- **One manager for all projects:** one place, but its list is long, its conversation mixes projects, and each message would carry the records of all of them. The developer chose one per project.
- **Letting it edit files directly:** faster for one-line changes, but then work happens outside the list, without a branch to review.
- **Starting builds without a card:** a misheard sentence would start work in the wrong project.
- **A list of its own, kept by the agent:** it would go stale as builds end and merge elsewhere.

## Consequences
+ Saying what to build, seeing where it stands and merging it happen in one place.
+ The lists cost no Claude usage; the ready-made questions are normal chat messages.
− Every message carries the project's list, so a project with many open records costs more per message than a plain chat.
− Even the smallest change is a build with a card.
− On the Mac the Manager is ⌘1, so the other sections' numbers moved up by one.
