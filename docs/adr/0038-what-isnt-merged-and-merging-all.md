# ADR 0038: The manager says what isn't merged, and merges all of it with one card

## Status
Proposed (2026-12-30). Extends ADR 0034 (points 1 to 3).

## Context
Asked on 2026-12-30: "I want you to tell me like what are the fixes I have built and are not merged [to] the main branch … If I ask it like to merge all of them, would it be able to do that?" The manager's list knew which builds waited, but not which could merge, nor that builds merged into the branch being worked on still weren't in main. It merged one build per card, and uncommitted work in the way only showed as an error after the tap.

## Decision
1. **`not_merged` asks git, on the question** (`companion/src/unmerged.ts`): finished builds on their own branches (ready, clashing and where, held up by uncommitted work, stopped halfway), builds that are only in the developer's own branch, their other branches not in main, and what's uncommitted. No model decides any of it.
2. **`merge_build` takes one record, several, all, or a branch of the developer's.** Still one card and one tap. "All" is this project's finished builds, oldest first.
3. **The merges are tried first, one on top of the other,** with `merge-tree` and unreferenced commits, so the card lists what goes in and what stays out and why. Nothing moves until the tap.
4. **Each build merges as it does alone** (ADR 0005), into the branch it was made from. One that changed after the card, or can't go in any more, is left as it was; the others go on, and the answer names both.
5. **A branch into main is a card of its own,** never part of "all". Main moves; the branch, the checkout and uncommitted work don't. Nothing is pushed.
6. **Clashes aren't settled by the merge.** The manager offers one new build that brings the clashing branches together, which then merges with one card.

## Alternatives considered
- **A card per build:** twenty taps for twenty builds.
- **All or nothing:** one clash would hold up everything else.
- **Settling clashes by itself during "merge all":** code nobody asked for or saw would land in the project.

## Consequences
+ "Merge all" is one tap, and the card says beforehand what it can't do.
- Builds made from main while the work happens on another branch merge into main, and may clash with that branch later.
- Trying the merges leaves unreferenced objects in the repository until git cleans them up.
