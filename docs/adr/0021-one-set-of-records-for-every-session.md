# ADR 0021: One set of records for every session

## Status
Proposed (2026-12-25).

## Context
Asked 2026-12-25: a session asked "is this done?" should know every note, reminder, activity and task, and say when something is only a note, in planning or just started. Until now a chat saw the titles of its own project's open notes, and a build saw none. The stored status misled too: a note says "building" until its build is merged, days after the build has finished.

## Decision
1. **One module reads what is already stored** (`companion/src/knowledge.ts`): notes, reminders, client activities, builds and threads, across all projects. Nothing is copied or summarized by a model.
2. **Where a thing stands is worked out in code**, from the note, its build and the review together: not started, in planning, in progress, to review (built, not merged), built (merged or marked built), done, put off, dropped. Each comes with a sentence saying what DevOS can't tell (merged is not deployed; a session that ended in their own checkout is not proof it is complete). A build that changed no code reads "nothing built".
3. **Every chat, investigation, build and the brief's chat gets two read-only tools**, `search_records` and `open_record`, allowed without asking, and the rule for answering: say where it stands first; something written down is not something done; check the code where it can be opened.
4. **Without asking**, they are also told their project's records in short, and a chat the records that share words with the latest message. Gemini has no tools, so that is all it gets.
5. **The activity assessments don't get them**: they run by themselves on text clients wrote (ADR 0018).

## Alternatives considered
- **A search index or embeddings:** about 550 records are read and ranked in about 40 ms; an index would add something to keep in step.
- **A knowledge file Claude writes and updates:** it goes stale, and it is a second place that can be wrong.

## Consequences
+ An answer about one project can use what was noted in another.
- It finds words, not meanings: a record that uses different words is missed unless Claude tries others.
- Threads come from Haiku's reading of sessions, and can lag or be wrong; the rule has Claude check the code.
- Claude Code opened at the Mac itself doesn't have these tools: that needs a change to the machine's Claude settings.
