# ADR 0025: Notes of one project are built to fit together, and merged with one tap

## Status
Proposed (2026-12-26). Builds on ADR 0005 and 0023.

## Context
Asked by voice on 2026-12-26: ideas keep coming for one project, and are run one by one. "Is there a way to run it simultaneously without affecting each other's code and complementing each other's code?"

A batch (ADR 0023) already built notes side by side, each in its own copy. But builds in one project didn't see each other's work: two that touched the same lines conflicted at the second merge, which the phone couldn't resolve, each had to be merged by itself, and a new idea had to wait until the batch had ended.

The developer was asked beforehand how clashes, approving, new ideas and the number at once should work, and gave no answer. The choices below are DevOS's own.

## Decision
1. **Notes that plan to change the same files take turns.** The reading before the start names the files (ADR 0023, 2). A note that shares one with a note before it, or at work, in its project waits for it; others go past it. The page says so before the start.
2. **The second stands on the first.** Its copy starts from the base branch plus the finished notes that changed its files, joined in git's object store like every merge here. A note with nothing in common starts from the base branch, so it can still be merged or thrown away by itself.
3. **Each build knows the others** of its project in the batch: what is in its copy already, finished elsewhere, being built (it may read that copy), or still to come. It leaves their work to them.
4. **A finished note is checked against the finished ones and the base branch** (`git merge-tree`, no model). When it clashes, DevOS starts the merge in its copy and its own session settles it, as it knows what it built. At most two such rounds. One that fails, or is cut off, is taken back: the branch is as it was, and the note is "needs you" with whom it clashes and where.
5. **What a build stands on is recorded** (`tasks.builds_on`, as commits, so a merge by hand counts). Its review shows only its own changes. It can't be merged before the ones below it, and those can't be discarded while it stands on them: either would bring in, or keep, work nobody agreed to.
6. **"Merge all" on the report** merges a project's finished notes in the right order, after one confirmation. One that can't go stays and says why. Each can still be reviewed and merged by itself. Nothing is merged without a tap, and nothing is pushed.
7. **A new idea can join a running batch.** It is read and asks its questions like the others, and goes into the line once nothing is open, or with "Build it, Claude decides the rest". One still open when the batch ends becomes the next batch, with its questions.
8. **Still at most two builds at once,** and fewer when the Mac has no room (ADR 0023, 8).
9. **"Fit it in"** on the changes of any finished build that conflicts with its base branch, also outside a batch: the same round, with only the base branch brought in. A file with conflict marks left in it counts as a conflict, never as ready to merge.

## Alternatives considered
- **One shared branch per project that every note is built on:** simplest to merge, but one unwanted note is then under all later ones.
- **All side by side, conflicts solved at the end:** every shared file costs an extra round, and the second build works without knowing what the first made.
- **All one after the other:** never clashes and takes twice as long; most notes have nothing in common.
- **Merging finished notes into the base branch by itself:** ADR 0005 leaves that to the developer.
- **One more Claude run that tests all notes together:** not done; it costs a run per project and batch. The report says that nobody has tried them together.

## Consequences
+ The finished notes of a batch go into the project with one tap, without conflicts.
+ A conflict is no longer a dead end on the phone.
− In a project where many notes touch the same large file, most of them take turns.
− Throwing away a note that others stand on means throwing those away first, or having them take it out.
− Git finds lines that clash, not ideas that do. Two notes can go together in git and still contradict each other; telling the builds about each other makes that less likely, not impossible.
− Only notes of one batch are fitted together: open builds from elsewhere show a conflict at the merge, and then "Fit it in" helps.
− A note that finished only a part isn't checked until it is done.
− A build across several projects (ADR 0038) is checked in its own project's copy only, and is never fitted in by itself: its conflicts are settled on the Mac.
