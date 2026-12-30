# ADR 0038: Notes merged by hand, built as one task, across projects too

## Status
Proposed (2026-12-26). Builds on ADR 0005 (a worktree and branch per task).

## Context
DevOS suggests merging a project's notes that are parts of one plan. It missed notes with a similar fix on the same or a similar system, and there was no way to merge them yourself. Asked: "Add an extra option to manually merge similar nodes, so they're built together as the same task, in one build." Their answers: notes of different projects become **one task, several projects**; **Claude writes one plan**; the notes are **picked on the Notes page**.

## Decision
1. **Pick on the Notes page.** The picking button that already starts a batch now offers "Merge into one" too, and a long press on a note has "Merge with other notes…". No new icon: the bar has no room for one on a phone.
2. **Same merge as a suggested one** (`plans.ts`): Sonnet writes one note, the originals are hidden, "Unmerge" brings them back, the highest priority, most urgent reminder and earliest due date are kept. The prompt says each note's project and that two alike notes about different places stay two pieces of work.
3. **One project holds the merged note:** one with code first, then the one with most of the picked notes, then the first picked. The others are read from the merged notes themselves (no extra field on notes); each original keeps its own project, so unmerging puts it back where it was.
4. **A task can have several copies.** `tasks.also` lists a worktree per other project, all on the same `devos/<id>` branch. Claude gets them as additional directories, is told which is which, and gets each project's CLAUDE.md and memory index. The developer's checkouts stay untouched.
5. **One review, one Merge.** The changes of all copies are shown together, each file under its project. A conflict or uncommitted work in the way in any of them stops all of them before anything moves. Discard removes every copy.

## Alternatives considered
- **One build per project:** not what they chose; the shared fix would be made twice by two agents that don't see each other.
- **One copy, editing the other project's checkout:** breaks the rule that the checkout changes only on Merge.

## Consequences
+ A fix shared by two apps is built once, with both in view, and reviewed together.
− A merge across repositories can't be truly atomic: if git fails after the checks, one project may be merged and another not. The message says which, and Merge again does the rest.
− "Run on phone", Preview, the task's terminal and a value typed for an environment variable act on the first project's copy only.
