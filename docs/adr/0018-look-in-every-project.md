# ADR 0018: Claude on the phone has the access Claude Code has at the Mac

## Status
Proposed (2026-12-23). Replaces the "Look in the code" fence (milestone 10) and the rules on secrets and pushing of milestone 12. Follows ADR 0015 (work as at the Mac). Point 3 is replaced for chats by ADR 0019: a card with a button, not a typed yes.

## Context
Working on a frontend from the phone, the developer was told Claude couldn't see their other projects: "I want access to everything." A first version opened every project for reading but kept secrets and some folders closed. The answer to that: "give it all access the mac claude have."

What still differed from the Mac:
- **Chats** could only read, through a fence (`codeGuard`): no `.env`, no changes, no commands but git's read ones, and nothing at all in a note with no code folder.
- **Builds** were told to stay in their folder and never open secrets, and stopped to ask when a command named a `.env`.

## Decision
1. **A chat with "Full access" is Claude Code as at the Mac:** its own system prompt, the developer's settings, memory and CLAUDE.md, every tool, auto mode when "Don't ask" is on, in the project's own folder. It changes and runs things when asked, and leaves changes uncommitted unless told otherwise. The switch is on every note, and on by default where the project has code. Off is the quick answer from notes and the web, as before.
2. **Secrets are used as at the Mac,** in chats, builds and continued sessions. A value is shown only when the developer asks for it. With "Don't ask" off, a build asks before opening one.
3. **A push, deploy or publish waits for the developer.** Builds and sessions ask on the phone. A chat can't stop halfway, so the command is held, Claude asks in its reply, and the next message has to be a yes. The yes covers that push or deploy, once: not another branch, not `--force`. Runs nobody is watching never push or deploy.
4. **With "Don't ask" off, looking never waits** (`onlyLooks`): ls, cat, grep, git log and the like run without a yes. Anything that could change something asks.
5. **Chats and builds are told where each project's folder is.** Without the list, a test build searched the whole home folder (43 s).
6. **Another project is changed only when the developer asks,** and irreversible steps on production data need their go-ahead in the conversation. These are instructions, as at the Mac, not locks.
7. **Activity assessments keep the read-only fence** (every project, no secrets, no `~/Library`, no DevOS data). They run by themselves on text other people wrote in the CRM, so a sentence in an activity must not be able to run a command or read a key.

## Alternatives considered
- **Keep secrets closed to chats:** rejected by the developer, and at the Mac they aren't.
- **Push without asking:** rejected. Asking before each push and deploy is the developer's own choice of 2026-12-22.
- **Approval cards in chats, as builds have:** better than a yes in the next message, but a bigger change. Revisit if saying yes gets in the way. (It did, the same day: ADR 0019.)
- **Full access for assessments too:** rejected, see 7.

## Consequences
+ A question or a change that spans a frontend and its backend is done from one chat, on any note.
+ The reply lists what was changed, read and run.
− A chat now edits the developer's own checkout. A bigger change is better as a build, on its own branch; the chat offers one.
− What a chat reads, secrets included when asked, is stored in DevOS's database on the Mac and shown on the phone.
− Each message costs more than a quick answer: Claude Code's own prompt, and the project's memory.
? `~/Desktop`, `~/Documents` and `~/Downloads`: macOS may ask on the Mac's screen the first time, and the command waits.
