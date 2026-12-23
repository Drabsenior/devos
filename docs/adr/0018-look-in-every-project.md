# ADR 0018: Chats, assessments and builds can look in every project on the Mac

## Status
Proposed (2026-12-23). Widens the "Look in the code" fence (milestone 10) and the build rules of milestone 12. Follows ADR 0015 (work as at the Mac).

## Context
Working on a frontend from the phone, the developer was told Claude couldn't see their other projects. They had already asked for everything to work as at the Mac, and asked again: "I want access to everything." Two separate rules caused it, both reproduced on 2026-12-23 with two throwaway repos (`scripts/cross-project-test.ts`):
- **Chats and activity assessments** refused every path outside the project's own folder (`codeGuard`). The answer: "I'm limited to reading this project's folder."
- **Builds** could read other projects, but DevOS's rules told them "Stay inside this folder".

At the Mac, Claude Code has neither limit.

## Decision
1. **Chats and assessments may read anywhere on the Mac**, still read-only. They are told where each project's folder is, and may run git's read commands in another project (`git -C <folder> log`).
2. **Some places stay closed to chats** (`closedToChat` in `folders.ts`), checked on the path as written and on where its links lead:
   - secret files (`.env`, keys, service accounts), in every project;
   - `~/Library`, hidden folders and the media folders in the home folder, where the Mac keeps logins and settings;
   - DevOS's own data (the phone's token, the push key);
   - `~/Desktop`, `~/Documents`, `~/Downloads` and other disks, where macOS asks on the Mac's screen and the companion would wait;
   - a search over the whole home folder, which would walk into all of these.
3. **Builds are told to look in other projects when it helps,** and get the same list of folders. Without it, a test build searched the whole home folder (43 s), which can also walk into `~/Desktop`. Their changes go in their own copy, to be reviewed and merged. They change another project only when the developer asks, and say so in the summary. Automatic runs may read other projects but never change them.
4. **The chat's git commands only list and print.** With every repository in reach, forms that got through before are now refused: `git branch -D` or a new branch, moving or deleting a tag, `--output` (writes a file), and `git diff` of files in closed places.
5. **Leaving a secret file out isn't touching it.** The Bash guard asked about `grep -v "\.env"` and `find … -not -name ".env*"`, which stopped a build on its way through a backend. Naming the file itself still counts.

## Alternatives considered
- **Only projects linked in DevOS:** rejected. It is the same limit with a longer list, and fails for the next folder that isn't linked.
- **No closed places at all:** rejected for chats. The developer asked to see their projects; keys and logins aren't needed for that, and a read in `~/Desktop` can hang the chat.
- **Let builds change any project freely:** rejected. Those changes would skip the review and merge on the phone. Asking for it is enough.

## Consequences
+ A question or a build that spans a frontend and its backend is answered from both.
+ The answer shows what was read in other projects (`~/shop-api/src/server.js`).
− One more list in the instructions (each project and its folder), so slightly more tokens per chat message and build.
− A chat about one project can quote code from another.
− A build that tries to print another project's `.env` still asks on the phone, as for its own.
? Notes with no code folder still can't look in code. Revisit if that gets in the way too.
